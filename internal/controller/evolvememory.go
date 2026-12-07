package controller

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	v1 "github.com/AgentToolkit/altk-evolve-operator/api/v1alpha1"
	"github.com/AgentToolkit/altk-evolve-operator/internal/catalog"
	"github.com/AgentToolkit/altk-evolve-operator/internal/database"
	"github.com/AgentToolkit/altk-evolve-operator/internal/render"
	"github.com/AgentToolkit/altk-evolve-operator/internal/revision"
	"github.com/AgentToolkit/altk-evolve-operator/internal/validation"
	apps "k8s.io/api/apps/v1"
	autoscaling "k8s.io/api/autoscaling/v2"
	coord "k8s.io/api/coordination/v1"
	core "k8s.io/api/core/v1"
	netv1 "k8s.io/api/networking/v1"
	policy "k8s.io/api/policy/v1"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	"k8s.io/apimachinery/pkg/api/meta"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/types"
	"k8s.io/utils/ptr"
	ctrl "sigs.k8s.io/controller-runtime"
	"sigs.k8s.io/controller-runtime/pkg/client"
	"sigs.k8s.io/controller-runtime/pkg/controller/controllerutil"
	"sigs.k8s.io/controller-runtime/pkg/handler"
	"sigs.k8s.io/controller-runtime/pkg/reconcile"
	"strconv"
	"time"
)

const Finalizer = "evolve.agenttoolkit.github.io/delete-data"
const secretIndex = "evolve.secret-reference"

// Evidence must come from an authenticated runtime channel and verified workload
// identity. The observer does not substitute for scheduler or data-flow qualification.
type Evidence struct {
	Revision, Version, EvolveVersion, Image, BindingID string
	Initialized, DatabaseHealthy, SchedulerHealthy     bool
	ReplicaUIDs                                        []types.UID
}
type Observer interface {
	Observe(context.Context, *v1.EvolveMemory) (Evidence, error)
}
type Reconciler struct {
	client.Client
	Reader         client.Reader
	StorageFactory func(context.Context, *v1.EvolveMemory) (*StorageManager, DatabaseEndpoint, error)
	Releases       map[string]catalog.Release
	Observer       Observer
	DNS, Probes    []netv1.NetworkPolicyPeer
}

func condition(m *v1.EvolveMemory, typ string, ok bool, reason, message string) {
	s := metav1.ConditionFalse
	if ok {
		s = metav1.ConditionTrue
	}
	meta.SetStatusCondition(&m.Status.Conditions, metav1.Condition{Type: typ, Status: s, Reason: reason, Message: message, ObservedGeneration: m.Generation})
}
func (r *Reconciler) finish(ctx context.Context, m *v1.EvolveMemory, base *v1.EvolveMemory) (ctrl.Result, error) {
	m.Status.ObservedGeneration = m.Generation
	m.Status.LastReconciledTime = time.Now().UTC().Format(time.RFC3339)
	return ctrl.Result{RequeueAfter: 60 * time.Second}, r.Status().Patch(ctx, m, client.MergeFromWithOptions(base, client.MergeFromWithOptimisticLock{}))
}
func (r *Reconciler) Reconcile(ctx context.Context, req ctrl.Request) (ctrl.Result, error) {
	ctx, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()
	m := &v1.EvolveMemory{}
	reader := r.Reader
	if reader == nil {
		reader = r.Client
	}
	if e := reader.Get(ctx, req.NamespacedName, m); e != nil {
		return ctrl.Result{}, client.IgnoreNotFound(e)
	}
	base := m.DeepCopy()
	condition(m, "Ready", false, "Reconciling", "Desired state has not been verified.")
	if !m.DeletionTimestamp.IsZero() {
		return r.shutdown(ctx, m, base, true)
	}
	if m.Spec.Lifecycle.DesiredState == "Stopped" {
		if !controllerutil.ContainsFinalizer(m, Finalizer) {
			controllerutil.AddFinalizer(m, Finalizer)
			return ctrl.Result{RequeueAfter: time.Millisecond}, r.Patch(ctx, m, client.MergeFromWithOptions(base, client.MergeFromWithOptimisticLock{}))
		}
		return r.shutdown(ctx, m, base, false)
	}
	if e := validation.Spec(m.Spec); e != nil {
		condition(m, "Accepted", false, "InvalidConfiguration", e.Error())
		return r.finish(ctx, m, base)
	}
	release, ok := r.Releases[m.Spec.Runtime.Version]
	customImage := m.Spec.Runtime.Image != ""
	if customImage {
		release = catalog.Release{Version: m.Spec.Runtime.Version, Image: m.Spec.Runtime.Image}
		ok = true
	}
	if !ok || (!customImage && !release.Valid()) {
		condition(m, "Accepted", false, "UnsupportedRuntimeVersion", "No accepted runtime release matches this version.")
		condition(m, "UpgradeBlocked", true, "UnsupportedRuntimeVersion", "Runtime acceptance gates have not passed for this version.")
		return r.finish(ctx, m, base)
	}
	if !release.Accepts(m.Status.Runtime.Version) {
		condition(m, "UpgradeBlocked", true, "MigrationRequired", "Requested runtime version requires a verified migration/compatibility path.")
		condition(m, "Ready", false, "UpgradeBlocked", "Existing compute is preserved pending a supported upgrade.")
		return r.finish(ctx, m, base)
	}
	if !controllerutil.ContainsFinalizer(m, Finalizer) {
		controllerutil.AddFinalizer(m, Finalizer)
		return ctrl.Result{RequeueAfter: time.Millisecond}, r.Patch(ctx, m, client.MergeFromWithOptions(base, client.MergeFromWithOptimisticLock{}))
	}
	allocated, e := r.claim(ctx, m)
	if e != nil {
		return ctrl.Result{}, e
	}
	if !allocated {
		condition(m, "Accepted", false, "NamespaceAlreadyAllocated", "Namespace allocation belongs to another resource or retained dataset.")
		return r.finish(ctx, m, base)
	}
	condition(m, "Accepted", true, "Valid", "Desired configuration is supported.")
	secrets := make([]core.Secret, len(secretNames(m)))
	for i, n := range secretNames(m) {
		if e := r.Get(ctx, types.NamespacedName{Namespace: m.Namespace, Name: n}, &secrets[i]); e != nil {
			if !apierrors.IsNotFound(e) {
				return ctrl.Result{}, e
			}
			condition(m, "DependenciesReady", false, "SecretMissing", "A required same-namespace Secret is missing.")
			condition(m, "Ready", false, "DependenciesUnavailable", "Required dependencies are unavailable.")
			return r.finish(ctx, m, base)
		}
	}
	if e := validation.Secrets(m, &secrets[0], &secrets[1], &secrets[2]); e != nil {
		condition(m, "DependenciesReady", false, "SecretInvalid", e.Error())
		condition(m, "Ready", false, "DependenciesUnavailable", "Required dependencies failed validation.")
		return r.finish(ctx, m, base)
	}
	if m.Spec.Auth.CABundleSecretRef != nil {
		if e := validation.CABundle(&secrets[3]); e != nil {
			condition(m, "DependenciesReady", false, "SecretInvalid", e.Error())
			condition(m, "Ready", false, "DependenciesUnavailable", "Required dependencies failed validation.")
			return r.finish(ctx, m, base)
		}
	}
	if m.Spec.SourcesSecretRef != nil && len(secrets[len(secrets)-1].Data["sources.json"]) == 0 {
		condition(m, "DependenciesReady", false, "SecretInvalid", "Source configuration Secret must contain sources.json.")
		condition(m, "Ready", false, "DependenciesUnavailable", "Required source configuration unavailable.")
		return r.finish(ctx, m, base)
	}
	condition(m, "DependenciesReady", true, "Available", "Referenced dependencies are resolved.")
	m.Status.DesiredRevision = revision.Desired(m.Spec, release, secrets)
	storage, endpoint, e := r.storage(ctx, m)
	if e != nil {
		condition(m, "StorageReady", false, "ProvisioningUnavailable", "Provisioning credentials or configuration are unavailable.")
		return r.finish(ctx, m, base)
	}
	if m.Status.Storage.ProvisioningBinding == "" && storage.BindingID != "" {
		m.Status.Storage.ProvisioningBinding = storage.BindingID
		// Persist target identity before any external side effects, including
		// credential creation. Secret edits must not redirect cleanup elsewhere.
		return r.finish(ctx, m, base)
	}
	runtimeSecret, e := storage.Ensure(ctx, m, endpoint)
	if e != nil {
		condition(m, "StorageReady", false, "ProvisioningFailed", "Database provisioning failed; check allocation and credentials.")
		_, statusErr := r.finish(ctx, m, base)
		return ctrl.Result{}, errors.Join(e, statusErr)
	}
	m.Status.Storage.RuntimeSecretName = runtimeSecret.Name
	secrets = append(secrets, *runtimeSecret)
	m.Status.DesiredRevision = revision.Desired(m.Spec, release, secrets)
	for _, obj := range render.Objects(m, release, m.Status.DesiredRevision, r.DNS, r.Probes) {
		if e = r.applyChild(ctx, m, obj); e != nil {
			condition(m, "RuntimeReady", false, "Unhealthy", "Child resource ownership or apply conflict; resolve without forced adoption.")
			_, statusErr := r.finish(ctx, m, base)
			return ctrl.Result{}, errors.Join(e, statusErr)
		}
	}
	condition(m, "RuntimeReady", false, "Starting", "Waiting for verified runtime acknowledgement.")
	condition(m, "StorageReady", false, "RuntimePreflightPending", "Database is provisioned; waiting for runtime storage verification.")
	condition(m, "Progressing", true, "RolloutInProgress", "Waiting for the desired runtime revision.")
	if r.Observer != nil {
		ev, err := r.Observer.Observe(ctx, m)
		sts := &apps.Deployment{}
		stsErr := r.Get(ctx, types.NamespacedName{Namespace: m.Namespace, Name: m.Name + "-runtime"}, sts)
		if err == nil && stsErr == nil && sts.Status.ObservedGeneration == sts.Generation && sts.Spec.Replicas != nil && *sts.Spec.Replicas >= m.Spec.Runtime.MinReplicas && sts.Status.ReadyReplicas == *sts.Spec.Replicas && sts.Status.UpdatedReplicas == *sts.Spec.Replicas && sts.Status.Replicas == *sts.Spec.Replicas && r.replicasVerified(ctx, m, ev, release.Image, *sts.Spec.Replicas) && ev.Revision == m.Status.DesiredRevision && ev.Version == release.Version && ev.Image == release.Image && (release.EvolveVersion == "" || ev.EvolveVersion == release.EvolveVersion) && ev.BindingID == m.Spec.Storage.BindingID && ev.Initialized && ev.DatabaseHealthy && ev.SchedulerHealthy {
			m.Status.AppliedRevision = ev.Revision
			m.Status.Runtime.Version = ev.Version
			m.Status.Runtime.Image = ev.Image
			m.Status.Runtime.EvolveVersion = ev.EvolveVersion
			m.Status.Storage.BindingID = ev.BindingID
			m.Status.Storage.Initialized = true
			m.Status.Endpoint.Url = "https://" + m.Name + "-api." + m.Namespace + ".svc.cluster.local/api/evolve"
			for _, typ := range []string{"Ready", "RuntimeReady", "StorageReady"} {
				condition(m, typ, true, "Available", "Runtime revision and storage preflight verified.")
			}
			condition(m, "Progressing", false, "Complete", "Desired revision acknowledged.")
			// Capacity conditions are evaluated below, including missing metrics.
			condition(m, "Stopped", false, "Running", "Runtime is running.")
			condition(m, "UpgradeBlocked", false, "Compatible", "Runtime compatibility verified.")
		}
	}
	r.capacityConditions(ctx, m)
	return r.finish(ctx, m, base)
}
func (r *Reconciler) claim(ctx context.Context, m *v1.EvolveMemory) (bool, error) {
	lease := &coord.Lease{ObjectMeta: metav1.ObjectMeta{Name: m.Name + "-allocation", Namespace: m.Namespace, Annotations: map[string]string{render.BindingAnnotation: m.Spec.Storage.BindingID}, OwnerReferences: []metav1.OwnerReference{*metav1.NewControllerRef(m, v1.GroupVersion.WithKind("EvolveMemory"))}}, Spec: coord.LeaseSpec{HolderIdentity: ptr.To(string(m.UID))}}
	if e := r.Create(ctx, lease); e == nil {
		return true, nil
	} else if !apierrors.IsAlreadyExists(e) {
		return false, e
	}
	if e := r.Get(ctx, client.ObjectKeyFromObject(lease), lease); e != nil {
		return false, e
	}
	return lease.Spec.HolderIdentity != nil && *lease.Spec.HolderIdentity == string(m.UID) && lease.Annotations[render.BindingAnnotation] == m.Spec.Storage.BindingID, nil
}
func (r *Reconciler) applyChild(ctx context.Context, m *v1.EvolveMemory, obj client.Object) error {
	kinds, _, err := r.Scheme().ObjectKinds(obj)
	if err != nil {
		return err
	}
	if len(kinds) == 0 {
		return errors.New("child type is unregistered")
	}
	obj.GetObjectKind().SetGroupVersionKind(kinds[0])
	existing := obj.DeepCopyObject().(client.Object)
	missing := false
	if e := r.Get(ctx, client.ObjectKeyFromObject(obj), existing); e != nil && !apierrors.IsNotFound(e) {
		return e
	} else if e == nil && (!metav1.IsControlledBy(existing, m) || existing.GetLabels()[render.UIDLabel] != string(m.UID)) {
		return errors.New("child ownership conflict")
	} else if apierrors.IsNotFound(e) {
		missing = true
	}
	if !missing {
		if err := generationMatches(existing, m); err != nil {
			return err
		}
		obj.SetResourceVersion(existing.GetResourceVersion())
	}
	// SSA deliberately omits ForceOwnership; another manager's conflict is actionable.
	if missing {
		existing = obj.DeepCopyObject().(client.Object)
		if e := r.Create(ctx, existing, client.FieldOwner("evolve-memory-initializer")); e != nil {
			return e
		}
	}
	// POST reserves the name atomically. Transfer only our initialization
	// ownership to the apply manager; never clear another actor or force fields.
	fields := existing.GetManagedFields()
	retained := make([]metav1.ManagedFieldsEntry, 0, len(fields))
	transfer := false
	for _, field := range fields {
		if field.Manager == "evolve-memory-initializer" {
			field.Manager = "evolve-memory-operator"
			field.Operation = metav1.ManagedFieldsOperationApply
			retained = append(retained, field)
			transfer = true
		} else {
			retained = append(retained, field)
		}
	}
	if transfer {
		patch, _ := json.Marshal([]map[string]any{
			{"op": "test", "path": "/metadata/uid", "value": string(existing.GetUID())},
			{"op": "test", "path": "/metadata/resourceVersion", "value": existing.GetResourceVersion()},
			{"op": "replace", "path": "/metadata/managedFields", "value": retained},
		})
		if e := r.Patch(ctx, existing, client.RawPatch(types.JSONPatchType, patch), client.FieldOwner("evolve-memory-ownership-transfer")); e != nil {
			return e
		}
	}
	obj.SetResourceVersion(existing.GetResourceVersion())
	if e := r.Patch(ctx, obj, client.Apply, client.FieldOwner("evolve-memory-operator")); e != nil {
		return e
	}
	if deployment, ok := obj.(*apps.Deployment); ok && (deployment.Spec.Replicas == nil || *deployment.Spec.Replicas < m.Spec.Runtime.MinReplicas) {
		patch := []byte(fmt.Sprintf(`{"metadata":{"resourceVersion":%q},"spec":{"replicas":%d}}`, obj.GetResourceVersion(), m.Spec.Runtime.MinReplicas))
		return r.Patch(ctx, obj, client.RawPatch(types.MergePatchType, patch), client.FieldOwner("evolve-runtime-bootstrap"))
	}

	return nil
}
func (r *Reconciler) shutdown(ctx context.Context, m, base *v1.EvolveMemory, deleting bool) (ctrl.Result, error) {
	// Remove autoscaling before stopping compute. A delayed HPA reconciliation
	// cannot recreate a deleted Deployment.
	for _, obj := range []client.Object{&autoscaling.HorizontalPodAutoscaler{}, &policy.PodDisruptionBudget{}} {
		err := r.Get(ctx, types.NamespacedName{Namespace: m.Namespace, Name: m.Name + "-runtime"}, obj)
		if err != nil && !apierrors.IsNotFound(err) {
			return ctrl.Result{}, err
		}
		if err == nil {
			if err = generationMatches(obj, m); err != nil {
				return ctrl.Result{}, err
			}
			if !metav1.IsControlledBy(obj, m) {
				condition(m, "Ready", false, "DeletionBlocked", "Scaling/disruption resource ownership conflict.")
				return r.finish(ctx, m, base)
			}
			uid, rv := obj.GetUID(), obj.GetResourceVersion()
			if err = r.Delete(ctx, obj, client.Preconditions{UID: &uid, ResourceVersion: &rv}); err != nil && !apierrors.IsNotFound(err) {
				return ctrl.Result{}, err
			}
			return ctrl.Result{RequeueAfter: time.Second}, nil
		}
	}

	sts := &apps.Deployment{}
	e := r.Get(ctx, types.NamespacedName{Namespace: m.Namespace, Name: m.Name + "-runtime"}, sts)
	if e != nil && !apierrors.IsNotFound(e) {
		return ctrl.Result{}, e
	}
	if e == nil {
		if e = generationMatches(sts, m); e != nil {
			return ctrl.Result{}, e
		}
		if !metav1.IsControlledBy(sts, m) {
			condition(m, "Ready", false, "DeletionBlocked", "Workload ownership conflict.")
			return r.finish(ctx, m, base)
		}
		b := sts.DeepCopy()
		sts.Spec.Replicas = ptr.To[int32](0)
		if e = r.Patch(ctx, sts, client.MergeFromWithOptions(b, client.MergeFromWithOptimisticLock{})); e != nil {
			return ctrl.Result{}, e
		}
		if e = r.Delete(ctx, sts, client.Preconditions{UID: &sts.UID, ResourceVersion: &sts.ResourceVersion}); e != nil && !apierrors.IsNotFound(e) {
			return ctrl.Result{}, e
		}
		return ctrl.Result{RequeueAfter: time.Second}, nil
	}
	pods := &core.PodList{}
	if e = r.List(ctx, pods, client.InNamespace(m.Namespace), client.MatchingLabels{render.UIDLabel: string(m.UID)}); e != nil {
		return ctrl.Result{}, e
	}
	if len(pods.Items) > 0 {
		condition(m, "Stopped", false, "DrainPending", "Waiting for runtime pods to terminate.")
		return r.finish(ctx, m, base)
	}
	if deleting {
		storage, _, err := r.storage(ctx, m)
		if err != nil {
			condition(m, "Ready", false, "DeletionBlocked", "Provisioning credentials are required to exclude database writers and delete data.")
			return r.finish(ctx, m, base)
		}
		if err = storage.Delete(ctx, m); err != nil {
			condition(m, "Ready", false, "DeletionBlocked", "Database cleanup is incomplete; credentials and finalizer are preserved.")
			_, statusErr := r.finish(ctx, m, base)
			return ctrl.Result{}, errors.Join(err, statusErr)
		}
		if m.Status.Storage.PvcName != "" {
			pvc := &core.PersistentVolumeClaim{}
			err = r.Get(ctx, types.NamespacedName{Namespace: m.Namespace, Name: m.Status.Storage.PvcName}, pvc)
			if err == nil {
				if pvc.Labels[render.UIDLabel] != string(m.UID) || pvc.Annotations[render.BindingAnnotation] != m.Spec.Storage.BindingID {
					condition(m, "Ready", false, "DeletionBlocked", "Supplemental volume ownership mismatch.")
					return r.finish(ctx, m, base)
				}
				if err = r.Delete(ctx, pvc, client.Preconditions{UID: &pvc.UID, ResourceVersion: &pvc.ResourceVersion}); err != nil {
					return ctrl.Result{}, err
				}
				return ctrl.Result{RequeueAfter: time.Second}, nil
			} else if !apierrors.IsNotFound(err) {
				return ctrl.Result{}, err
			}
		}
		controllerutil.RemoveFinalizer(m, Finalizer)
		return ctrl.Result{}, r.Patch(ctx, m, client.MergeFromWithOptions(base, client.MergeFromWithOptimisticLock{}))
	}
	storage, _, err := r.storage(ctx, m)
	if err != nil {
		condition(m, "Stopped", false, "StopBlocked", "Provisioning credentials are required to exclude old writers.")
		return r.finish(ctx, m, base)
	}
	if m.Status.Storage.ProvisioningBinding == "" && storage.BindingID != "" {
		m.Status.Storage.ProvisioningBinding = storage.BindingID
		return r.finish(ctx, m, base)
	}
	if err = storage.Suspend(ctx, m); err != nil {
		condition(m, "Stopped", false, "StopBlocked", "Database writer exclusion is incomplete.")
		_, statusErr := r.finish(ctx, m, base)
		return ctrl.Result{}, errors.Join(err, statusErr)
	}
	condition(m, "Stopped", true, "Requested", "Database login disabled and old sessions terminated; data retained.")
	condition(m, "RuntimeReady", false, "Stopped", "Runtime is stopped.")
	condition(m, "AutoscalingReady", false, "Stopped", "Autoscaling is disabled while stopped.")
	condition(m, "RedundancyReady", false, "Stopped", "Runtime is stopped.")
	condition(m, "Degraded", false, "Stopped", "Instance is intentionally stopped.")

	return r.finish(ctx, m, base)
}

func generationMatches(object client.Object, m *v1.EvolveMemory) error {
	value := object.GetAnnotations()[render.GenerationAnnotation]
	if value == "" {
		return nil
	}
	generation, e := strconv.ParseInt(value, 10, 64)
	if e != nil || generation > m.Generation {
		return database.ErrStale
	}
	return nil
}

func secretNames(m *v1.EvolveMemory) []string {
	names := []string{m.Spec.Storage.Postgres.ProvisioningSecretRef.Name, m.Spec.Model.CredentialsSecretRef.Name, m.Spec.Service.TlsSecretRef.Name}
	if m.Spec.Auth.CABundleSecretRef != nil {
		names = append(names, m.Spec.Auth.CABundleSecretRef.Name)
	}
	if m.Spec.SourcesSecretRef != nil { names = append(names, m.Spec.SourcesSecretRef.Name) }
	return names
}
func (r *Reconciler) SetupWithManager(mgr ctrl.Manager) error {
	if e := mgr.GetFieldIndexer().IndexField(context.Background(), &v1.EvolveMemory{}, secretIndex, func(o client.Object) []string { return secretNames(o.(*v1.EvolveMemory)) }); e != nil {
		return e
	}
	return ctrl.NewControllerManagedBy(mgr).For(&v1.EvolveMemory{}).Owns(&apps.Deployment{}).Owns(&autoscaling.HorizontalPodAutoscaler{}).Owns(&policy.PodDisruptionBudget{}).Owns(&core.Service{}).Owns(&core.ConfigMap{}).Owns(&core.Secret{}).Watches(&core.Secret{}, handler.EnqueueRequestsFromMapFunc(func(ctx context.Context, o client.Object) []reconcile.Request {
		var memories v1.EvolveMemoryList
		if r.List(ctx, &memories, client.InNamespace(o.GetNamespace()), client.MatchingFields{secretIndex: o.GetName()}) != nil {
			return nil
		}
		out := []reconcile.Request{}
		for _, m := range memories.Items {
			out = append(out, reconcile.Request{NamespacedName: client.ObjectKeyFromObject(&m)})
		}
		return out
	})).Watches(&core.PersistentVolumeClaim{}, handler.EnqueueRequestsFromMapFunc(func(ctx context.Context, o client.Object) []reconcile.Request {
		var memories v1.EvolveMemoryList
		if r.List(ctx, &memories, client.InNamespace(o.GetNamespace())) != nil {
			return nil
		}
		out := []reconcile.Request{}
		for _, m := range memories.Items {
			if string(m.UID) == o.GetLabels()[render.UIDLabel] {
				out = append(out, reconcile.Request{NamespacedName: client.ObjectKeyFromObject(&m)})
			}
		}
		return out
	})).Complete(r)
}
