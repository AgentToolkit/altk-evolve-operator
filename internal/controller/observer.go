package controller

import (
	"context"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"crypto/tls"
	"crypto/x509"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"net"
	"net/http"
	"time"

	v1 "github.com/AgentToolkit/altk-evolve-operator/api/v1alpha1"
	"github.com/AgentToolkit/altk-evolve-operator/internal/render"
	core "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/types"
	"sigs.k8s.io/controller-runtime/pkg/client"
)

type RuntimeObserver struct{ Reader client.Reader }
type runtimeStatus struct {
	Challenge        string    `json:"challenge"`
	PodUID           types.UID `json:"pod_uid"`
	Revision         string    `json:"revision"`
	BindingID        string    `json:"binding_id"`
	Image            string    `json:"image"`
	Version          string    `json:"version"`
	EvolveVersion    string    `json:"evolve_version"`
	Initialized      bool      `json:"initialized"`
	DatabaseHealthy  bool      `json:"database_healthy"`
	SchedulerHealthy bool      `json:"scheduler_healthy"`
}

func observationToken(password string) string {
	mac := hmac.New(sha256.New, []byte(password))
	mac.Write([]byte("evolve-runtime-observation-v1"))
	return hex.EncodeToString(mac.Sum(nil))
}

func (o *RuntimeObserver) Observe(ctx context.Context, m *v1.EvolveMemory) (Evidence, error) {
	ctx, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()
	var evidence Evidence
	credentials, cert := &core.Secret{}, &core.Secret{}
	if m.Status.Storage.RuntimeSecretName == "" {
		return evidence, errors.New("runtime credentials unavailable")
	}
	if err := o.Reader.Get(ctx, types.NamespacedName{Namespace: m.Namespace, Name: m.Status.Storage.RuntimeSecretName}, credentials); err != nil {
		return evidence, err
	}
	if !metav1.IsControlledBy(credentials, m) || credentials.Labels[render.UIDLabel] != string(m.UID) {
		return evidence, errors.New("runtime credential ownership mismatch")
	}
	var connection struct {
		Password string `json:"password"`
	}
	if err := json.Unmarshal(credentials.Data["connection.json"], &connection); err != nil || connection.Password == "" {
		return evidence, errors.New("runtime credentials invalid")
	}
	if err := o.Reader.Get(ctx, types.NamespacedName{Namespace: m.Namespace, Name: m.Spec.Service.TlsSecretRef.Name}, cert); err != nil {
		return evidence, err
	}
	roots := x509.NewCertPool()
	if !roots.AppendCertsFromPEM(cert.Data["tls.crt"]) {
		return evidence, errors.New("runtime TLS trust unavailable")
	}
	pods := &core.PodList{}
	if err := o.Reader.List(ctx, pods, client.InNamespace(m.Namespace), client.MatchingLabels{render.UIDLabel: string(m.UID)}); err != nil {
		return evidence, err
	}
	if len(pods.Items) == 0 || len(pods.Items) > 101 {
		return evidence, errors.New("invalid runtime replica count")
	}
	transport := &http.Transport{TLSClientConfig: &tls.Config{MinVersion: tls.VersionTLS12, RootCAs: roots, ServerName: m.Name + "-api." + m.Namespace + ".svc"}, Proxy: nil, DisableKeepAlives: true, ResponseHeaderTimeout: 3 * time.Second}
	defer transport.CloseIdleConnections()
	httpClient := &http.Client{Transport: transport, Timeout: 5 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return errors.New("runtime redirect rejected") }}
	for i, pod := range pods.Items {
		if !podReady(pod) || net.ParseIP(pod.Status.PodIP) == nil {
			return Evidence{}, errors.New("runtime pod unavailable")
		}
		nonce := make([]byte, 32)
		if _, err := rand.Read(nonce); err != nil {
			return Evidence{}, err
		}
		challenge := hex.EncodeToString(nonce)
		request, err := http.NewRequestWithContext(ctx, http.MethodGet, "https://"+net.JoinHostPort(pod.Status.PodIP, "8443")+"/internal/status", nil)
		if err != nil {
			return Evidence{}, err
		}
		request.Header.Set("Authorization", "Bearer "+observationToken(connection.Password))
		request.Header.Set("X-Evolve-Challenge", challenge)
		response, err := httpClient.Do(request)
		if err != nil {
			return Evidence{}, errors.New("runtime observation transport failed")
		}
		body, readErr := io.ReadAll(io.LimitReader(response.Body, 16385))
		response.Body.Close()
		if readErr != nil || response.StatusCode != http.StatusOK || len(body) > 16384 {
			return Evidence{}, errors.New("runtime observation rejected")
		}
		var status runtimeStatus
		if json.Unmarshal(body, &status) != nil || status.Challenge != challenge || status.PodUID != pod.UID || status.Revision != m.Status.DesiredRevision || status.BindingID != m.Spec.Storage.BindingID {
			return Evidence{}, errors.New("runtime observation identity mismatch")
		}
		current := Evidence{Revision: status.Revision, Version: status.Version, EvolveVersion: status.EvolveVersion, Image: status.Image, BindingID: status.BindingID, Initialized: status.Initialized, DatabaseHealthy: status.DatabaseHealthy, SchedulerHealthy: status.SchedulerHealthy}
		if i == 0 {
			evidence = current
		} else if evidence.Revision != current.Revision || evidence.Version != current.Version || evidence.EvolveVersion != current.EvolveVersion || evidence.Image != current.Image || evidence.BindingID != current.BindingID {
			return Evidence{}, errors.New("runtime replicas disagree")
		}
		evidence.Initialized = evidence.Initialized && current.Initialized
		evidence.DatabaseHealthy = evidence.DatabaseHealthy && current.DatabaseHealthy
		evidence.SchedulerHealthy = evidence.SchedulerHealthy && current.SchedulerHealthy
		evidence.ReplicaUIDs = append(evidence.ReplicaUIDs, pod.UID)
	}
	return evidence, nil
}
