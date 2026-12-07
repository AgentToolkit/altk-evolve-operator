package controller

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"crypto/tls"
	"crypto/x509"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"strconv"
	"strings"
	"time"

	v1 "github.com/AgentToolkit/altk-evolve-operator/api/v1alpha1"
	"github.com/AgentToolkit/altk-evolve-operator/internal/database"
	"github.com/AgentToolkit/altk-evolve-operator/internal/render"
	"github.com/jackc/pgx/v5"
	core "k8s.io/api/core/v1"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/types"
	"k8s.io/utils/ptr"
	"sigs.k8s.io/controller-runtime/pkg/client"
)

var ErrCredentials = errors.New("runtime credential Secret is missing, changed, or not owned by this allocation")

// DatabaseLifecycle excludes provisioner credentials from the Kubernetes Secret
// code path. Implementations hold the separately supplied admin connection.
type DatabaseLifecycle interface {
	Ensure(context.Context, string, string) (database.Allocation, error)
	Delete(context.Context, string) error
}

type GenerationLifecycle interface {
	Epoch(context.Context, string) (int64, error)
	EnsureGeneration(context.Context, string, string, int64, int64) (database.Allocation, error)
	Suspend(context.Context, string, int64) error
}

type DatabaseEndpoint struct {
	Host string
	Port int
	CA   []byte
}
type runtimeCredentials struct {
	Host     string `json:"host"`
	Port     int    `json:"port"`
	Database string `json:"dbname"`
	User     string `json:"user"`
	Password string `json:"password"`
}

type StorageManager struct {
	BindingID string
	Client    client.Client
	// Reader must bypass the informer cache, especially after a Create conflict.
	Reader   client.Reader
	Database DatabaseLifecycle
}

func (r *Reconciler) storage(ctx context.Context, m *v1.EvolveMemory) (*StorageManager, DatabaseEndpoint, error) {
	if r.StorageFactory != nil {
		return r.StorageFactory(ctx, m)
	}
	reader := r.Reader
	if reader == nil {
		reader = r.Client
	}
	secret := &core.Secret{}
	if e := reader.Get(ctx, types.NamespacedName{Namespace: m.Namespace, Name: m.Spec.Storage.Postgres.ProvisioningSecretRef.Name}, secret); e != nil {
		return nil, DatabaseEndpoint{}, e
	}
	for _, key := range []string{"host", "port", "dbname", "username", "password", "ca.crt"} {
		if len(secret.Data[key]) == 0 {
			return nil, DatabaseEndpoint{}, errors.New("provisioning Secret lacks required fields")
		}
	}
	port, e := strconv.Atoi(string(secret.Data["port"]))
	if e != nil || port < 1 || port > 65535 {
		return nil, DatabaseEndpoint{}, errors.New("invalid database port")
	}
	roots := x509.NewCertPool()
	if !roots.AppendCertsFromPEM(secret.Data["ca.crt"]) {
		return nil, DatabaseEndpoint{}, errors.New("invalid database CA")
	}
	config, e := pgx.ParseConfig("sslmode=verify-full")
	if e != nil {
		return nil, DatabaseEndpoint{}, e
	}
	config.Host = string(secret.Data["host"])
	config.Port = uint16(port)
	config.Database = string(secret.Data["dbname"])
	config.User = string(secret.Data["username"])
	config.Password = string(secret.Data["password"])
	config.ConnectTimeout = 10 * time.Second
	config.Fallbacks = nil
	config.TLSConfig = &tls.Config{MinVersion: tls.VersionTLS12, ServerName: config.Host, RootCAs: roots}
	config.RuntimeParams = map[string]string{"application_name": "evolve-operator", "statement_timeout": "20000", "lock_timeout": "10000"}
	bindingBytes, _ := json.Marshal([]any{config.Host, config.Port, config.Database, m.Spec.Storage.Postgres.TemplateDatabase})
	sum := sha256.Sum256(bindingBytes)
	binding := hex.EncodeToString(sum[:])
	if m.Status.Storage.ProvisioningBinding != "" && m.Status.Storage.ProvisioningBinding != binding {
		return nil, DatabaseEndpoint{}, errors.New("provisioning target changed; restore the original binding")
	}
	endpoint := DatabaseEndpoint{Host: config.Host, Port: port, CA: secret.Data["ca.crt"]}
	return &StorageManager{BindingID: binding, Client: r.Client, Reader: reader, Database: &database.Provisioner{Config: config, Template: m.Spec.Storage.Postgres.TemplateDatabase}}, endpoint, nil
}

func RuntimeSecretName(uid types.UID, epochs ...int64) string {
	name := "evolve-db-" + database.Names(string(uid)).Role[3:]
	if len(epochs) > 0 && epochs[0] > 1 {
		name += "-" + strconv.FormatInt(epochs[0], 10)
	}
	return name
}

func (s *StorageManager) credentials(ctx context.Context, m *v1.EvolveMemory, endpoint DatabaseEndpoint, epoch int64) (*core.Secret, string, error) {
	if m.UID == "" || endpoint.Host == "" || endpoint.Port < 1 || endpoint.Port > 65535 || len(endpoint.CA) == 0 {
		return nil, "", errors.New("allocation UID and database endpoint with CA required")
	}
	key := types.NamespacedName{Namespace: m.Namespace, Name: RuntimeSecretName(m.UID, epoch)}
	secret := &core.Secret{}
	e := s.Reader.Get(ctx, key, secret)
	if apierrors.IsNotFound(e) {
		entropy := make([]byte, 32)
		if _, e = rand.Read(entropy); e != nil {
			return nil, "", e
		}
		a := database.Names(string(m.UID))
		credentials := runtimeCredentials{Host: endpoint.Host, Port: endpoint.Port, Database: a.Database, User: a.Role, Password: base64.RawURLEncoding.EncodeToString(entropy)}
		payload, e := json.Marshal(credentials)
		if e != nil {
			return nil, "", e
		}
		secret = &core.Secret{ObjectMeta: metav1.ObjectMeta{Name: key.Name, Namespace: key.Namespace,
			Labels:          map[string]string{render.UIDLabel: string(m.UID)},
			OwnerReferences: []metav1.OwnerReference{*metav1.NewControllerRef(m, v1.GroupVersion.WithKind("EvolveMemory"))}},
			Type: core.SecretTypeOpaque, Immutable: ptr.To(true), Data: map[string][]byte{"connection.json": payload, "ca.crt": endpoint.CA}}
		if e = s.Client.Create(ctx, secret); e != nil {
			if !apierrors.IsAlreadyExists(e) {
				return nil, "", e
			}
			if e = s.Reader.Get(ctx, key, secret); e != nil {
				return nil, "", e
			}
		}
	} else if e != nil {
		return nil, "", e
	}
	if !metav1.IsControlledBy(secret, m) || secret.Labels[render.UIDLabel] != string(m.UID) || secret.Immutable == nil || !*secret.Immutable {
		return nil, "", ErrCredentials
	}
	var credentials runtimeCredentials
	if e = json.Unmarshal(secret.Data["connection.json"], &credentials); e != nil {
		return nil, "", ErrCredentials
	}
	a := database.Names(string(m.UID))
	if credentials.Host != endpoint.Host || credentials.Port != endpoint.Port || credentials.Database != a.Database || credentials.User != a.Role || len(credentials.Password) < 32 || string(secret.Data["ca.crt"]) != string(endpoint.CA) {
		return nil, "", ErrCredentials
	}
	return secret, credentials.Password, nil
}

// Ensure persists the password before PostgreSQL side effects. It returns a
// runtime Secret only after the database accepts the allocation/credential pair.
func (s *StorageManager) Ensure(ctx context.Context, m *v1.EvolveMemory, endpoint DatabaseEndpoint) (*core.Secret, error) {
	if !m.DeletionTimestamp.IsZero() {
		return nil, database.ErrDeleted
	}
	epoch := int64(1)
	versioned, hasGeneration := s.Database.(GenerationLifecycle)
	if hasGeneration {
		var e error
		epoch, e = versioned.Epoch(ctx, string(m.UID))
		if e != nil {
			return nil, e
		}
	}
	secret, password, e := s.credentials(ctx, m, endpoint, epoch)
	if e != nil {
		return nil, e
	}
	var allocation database.Allocation
	if hasGeneration {
		allocation, e = versioned.EnsureGeneration(ctx, string(m.UID), password, m.Generation, epoch)
	} else {
		allocation, e = s.Database.Ensure(ctx, string(m.UID), password)
	}
	if e != nil {
		return nil, e
	}
	if allocation != database.Names(string(m.UID)) {
		return nil, errors.New("database returned an unexpected allocation")
	}
	return secret, nil
}

func (s *StorageManager) Suspend(ctx context.Context, m *v1.EvolveMemory) error {
	provider, ok := s.Database.(GenerationLifecycle)
	if !ok {
		return errors.New("database provider lacks generation-aware stop/resume")
	}
	return provider.Suspend(ctx, string(m.UID), m.Generation)
}

// Delete is called only after workload recreation/scaling has been disabled.
// The provider excludes database writers; only then may credentials be removed.
func (s *StorageManager) Delete(ctx context.Context, m *v1.EvolveMemory) error {
	if m.UID == "" {
		return errors.New("allocation UID required")
	}
	key := types.NamespacedName{Namespace: m.Namespace, Name: RuntimeSecretName(m.UID)}
	secret := &core.Secret{}
	e := s.Reader.Get(ctx, key, secret)
	missing := apierrors.IsNotFound(e)
	if e != nil && !missing {
		return e
	}
	if !missing && (!metav1.IsControlledBy(secret, m) || secret.Labels[render.UIDLabel] != string(m.UID)) {
		return ErrCredentials
	}
	secrets := &core.SecretList{}
	if e = s.Reader.List(ctx, secrets, client.InNamespace(m.Namespace), client.MatchingLabels{render.UIDLabel: string(m.UID)}); e != nil {
		return e
	}
	for _, candidate := range secrets.Items {
		if strings.HasPrefix(candidate.Name, RuntimeSecretName(m.UID)) && !metav1.IsControlledBy(&candidate, m) {
			return ErrCredentials
		}
	}
	if e = s.Database.Delete(ctx, string(m.UID)); e != nil {
		return fmt.Errorf("database deletion incomplete: %w", e)
	}
	for _, candidate := range secrets.Items {
		if !strings.HasPrefix(candidate.Name, RuntimeSecretName(m.UID)) {
			continue
		}
		if e = client.IgnoreNotFound(s.Client.Delete(ctx, &candidate, client.Preconditions{UID: &candidate.UID, ResourceVersion: &candidate.ResourceVersion})); e != nil {
			return e
		}
	}
	return nil
}
