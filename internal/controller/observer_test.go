package controller

import (
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/tls"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/json"
	"encoding/pem"
	"math/big"
	"net"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	v1 "github.com/AgentToolkit/altk-evolve-operator/api/v1alpha1"
	"github.com/AgentToolkit/altk-evolve-operator/internal/render"
	core "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/runtime"
	"sigs.k8s.io/controller-runtime/pkg/client/fake"
)

func TestRuntimeObserverTLS(t *testing.T) {
	key, _ := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	template := &x509.Certificate{SerialNumber: big.NewInt(1), Subject: pkix.Name{CommonName: "runtime"}, DNSNames: []string{"memory-api.test.svc"}, NotBefore: time.Now().Add(-time.Hour), NotAfter: time.Now().Add(time.Hour), KeyUsage: x509.KeyUsageDigitalSignature, ExtKeyUsage: []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth}}
	der, err := x509.CreateCertificate(rand.Reader, template, template, &key.PublicKey, key)
	if err != nil {
		t.Fatal(err)
	}
	certificate := pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: der})
	listener, err := net.Listen("tcp", "127.0.0.1:8443")
	if err != nil {
		t.Fatal(err)
	}
	mode := "healthy"
	server := httptest.NewUnstartedServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer "+observationToken("test-password") {
			http.Error(w, "denied", 403)
			return
		}
		if mode == "redirect" {
			http.Redirect(w, r, "https://example.com", 302)
			return
		}
		status := runtimeStatus{Challenge: r.Header.Get("X-Evolve-Challenge"), PodUID: "pod", Revision: "revision", BindingID: "binding", Version: "0.0.0", EvolveVersion: "1.8.0", Image: "image", Initialized: true, DatabaseHealthy: true}
		switch mode {
		case "stale":
			status.Challenge = "old"
		case "identity":
			status.PodUID = "other"
		case "unhealthy":
			status.DatabaseHealthy = false
		}
		json.NewEncoder(w).Encode(status)
	}))
	server.Listener.Close()
	server.Listener = listener
	server.TLS = &tls.Config{Certificates: []tls.Certificate{{Certificate: [][]byte{der}, PrivateKey: key}}}
	server.StartTLS()
	defer server.Close()
	scheme := runtime.NewScheme()
	core.AddToScheme(scheme)
	v1.AddToScheme(scheme)
	m := &v1.EvolveMemory{ObjectMeta: metav1.ObjectMeta{Name: "memory", Namespace: "test", UID: "instance"}}
	m.Status.DesiredRevision = "revision"
	m.Spec.Storage.BindingID = "binding"
	m.Status.Storage.RuntimeSecretName = "credentials"
	m.Spec.Service.TlsSecretRef.Name = "tls"
	credentials := &core.Secret{ObjectMeta: render.Meta(m, ""), Data: map[string][]byte{"connection.json": []byte(`{"password":"test-password"}`)}}
	credentials.Name = "credentials"
	cert := &core.Secret{ObjectMeta: metav1.ObjectMeta{Name: "tls", Namespace: "test"}, Data: map[string][]byte{"tls.crt": certificate}}
	pod := &core.Pod{ObjectMeta: metav1.ObjectMeta{Name: "pod", Namespace: "test", UID: "pod", Labels: map[string]string{render.UIDLabel: "instance"}}, Status: core.PodStatus{PodIP: "127.0.0.1", Conditions: []core.PodCondition{{Type: core.PodReady, Status: core.ConditionTrue}}}}
	c := fake.NewClientBuilder().WithScheme(scheme).WithObjects(credentials, cert, pod).Build()
	observer := RuntimeObserver{Reader: c}
	for _, test := range []struct {
		name    string
		failure bool
	}{{"healthy", false}, {"stale", true}, {"identity", true}, {"redirect", true}, {"unhealthy", false}} {
		t.Run(test.name, func(t *testing.T) {
			mode = test.name
			result, err := observer.Observe(context.Background(), m)
			if (err != nil) != test.failure {
				t.Fatalf("result=%+v error=%v", result, err)
			}
			if !test.failure && (len(result.ReplicaUIDs) != 1 || result.DatabaseHealthy != (mode == "healthy") || result.SchedulerHealthy) {
				t.Fatalf("incorrect evidence: %+v", result)
			}
		})
	}
	// Trust the correct leaf but verify a different service name: never bypass DNS.
	m.Name = "wrong"
	if _, err := observer.Observe(context.Background(), m); err == nil {
		t.Fatal("TLS name mismatch accepted")
	}
}
