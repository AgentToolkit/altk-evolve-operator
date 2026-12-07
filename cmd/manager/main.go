package main

import (
	"flag"
	v1 "github.com/AgentToolkit/altk-evolve-operator/api/v1alpha1"
	"github.com/AgentToolkit/altk-evolve-operator/internal/catalog"
	"github.com/AgentToolkit/altk-evolve-operator/internal/controller"
	"k8s.io/apimachinery/pkg/runtime"
	clientgoscheme "k8s.io/client-go/kubernetes/scheme"
	"os"
	ctrl "sigs.k8s.io/controller-runtime"
	"sigs.k8s.io/controller-runtime/pkg/cache"
	"sigs.k8s.io/controller-runtime/pkg/healthz"
	"sigs.k8s.io/controller-runtime/pkg/log/zap"
	metrics "sigs.k8s.io/controller-runtime/pkg/metrics/server"
)

func main() {
	var namespace string
	flag.StringVar(&namespace, "namespace", "", "Required tenant namespace; cluster-wide Secret caching is disabled.")
	flag.Parse()
	ctrl.SetLogger(zap.New())
	if namespace == "" {
		ctrl.Log.Error(nil, "--namespace is required")
		os.Exit(2)
	}
	scheme := runtime.NewScheme()
	must(clientgoscheme.AddToScheme(scheme))
	must(v1.AddToScheme(scheme))
	mgr, e := ctrl.NewManager(ctrl.GetConfigOrDie(), ctrl.Options{Scheme: scheme, Cache: cache.Options{DefaultNamespaces: map[string]cache.Config{namespace: {}}}, LeaderElection: true, LeaderElectionID: "evolve-memory-controller", LeaderElectionNamespace: namespace, Metrics: metrics.Options{BindAddress: "0"}, HealthProbeBindAddress: ":8082"})
	must(e)
	r := &controller.Reconciler{Client: mgr.GetClient(), Reader: mgr.GetAPIReader(), Releases: catalog.Released, Observer: &controller.RuntimeObserver{Reader: mgr.GetAPIReader()}}
	must(r.SetupWithManager(mgr))
	must(mgr.AddHealthzCheck("healthz", healthz.Ping))
	must(mgr.AddReadyzCheck("readyz", healthz.Ping))
	must(mgr.Start(ctrl.SetupSignalHandler()))
}
func must(e error) {
	if e != nil {
		ctrl.Log.Error(e, "manager failed")
		os.Exit(1)
	}
}
