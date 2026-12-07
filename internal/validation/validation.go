package validation

import (
	"crypto/tls"
	"crypto/x509"
	"errors"
	v1 "github.com/AgentToolkit/altk-evolve-operator/api/v1alpha1"
	core "k8s.io/api/core/v1"
	"k8s.io/apimachinery/pkg/api/resource"
	"net/netip"
	"net/url"
	"strconv"
	"strings"
	"time"
)

func Spec(s v1.EvolveMemorySpec) error {
	if s.Runtime.MinReplicas < 2 || s.Runtime.MinReplicas > 32 || s.Runtime.MaxReplicas < s.Runtime.MinReplicas || s.Runtime.MaxReplicas > 100 || s.Runtime.Concurrency < 1 || s.Runtime.Concurrency > 32 {
		return errors.New("invalid runtime scaling bounds")
	}
	if strings.ContainsAny(s.Runtime.Image, " \t\r\n") {
		return errors.New("runtime image must not contain whitespace")
	}
	for _, raw := range []string{s.Model.BaseURL, s.Auth.IssuerURL} {
		u, err := url.Parse(raw)
		if err != nil || u.Scheme != "https" || u.Hostname() == "" || u.User != nil || u.RawQuery != "" || u.Fragment != "" {
			return errors.New("HTTPS endpoint without credentials, query or fragment required")
		}
		host := strings.ToLower(u.Hostname())
		if host == "localhost" || strings.HasSuffix(host, ".localhost") {
			return errors.New("local endpoints prohibited")
		}
		if ip, e := netip.ParseAddr(host); e == nil && (ip.IsLoopback() || ip.IsLinkLocalUnicast() || ip.IsUnspecified() || ip.IsMulticast()) {
			return errors.New("unsafe endpoint address")
		}
	}
	for _, c := range s.Network.EgressCIDRs {
		p, e := netip.ParsePrefix(c)
		if e != nil || p.Bits() == 0 {
			return errors.New("invalid or universal egress CIDR")
		}
	}
	if s.Resources == nil {
		return nil
	}
	// API currently restricts these maps to supported resources.
	requests := map[string]string{"cpu": s.Resources.Requests.Cpu, "memory": s.Resources.Requests.Memory, "ephemeral-storage": s.Resources.Requests.EphemeralStorage}
	limits := map[string]string{"cpu": s.Resources.Limits.Cpu, "memory": s.Resources.Limits.Memory, "ephemeral-storage": s.Resources.Limits.EphemeralStorage}
	for k, r := range requests {
		l := limits[k]
		var rq, lq resource.Quantity
		var err error
		if r != "" {
			rq, err = resource.ParseQuantity(r)
			if err != nil || rq.Sign() < 0 {
				return errors.New("invalid resource request")
			}
			if k == "cpu" && rq.Sign() == 0 {
				return errors.New("CPU request must be positive for autoscaling")
			}
		}
		if l != "" {
			lq, err = resource.ParseQuantity(l)
			if err != nil || lq.Sign() < 0 {
				return errors.New("invalid resource limit")
			}
		}
		if r != "" && l != "" && rq.Cmp(lq) > 0 {
			return errors.New("resource request exceeds limit")
		}
	}
	return nil
}
func Secrets(m *v1.EvolveMemory, db, model, cert *core.Secret) error {
	for _, k := range []string{"host", "port", "dbname", "username", "password", "ca.crt"} {
		if len(db.Data[k]) == 0 {
			return errors.New("PostgreSQL Secret missing required key")
		}
	}
	port, e := strconv.Atoi(string(db.Data["port"]))
	if e != nil || port < 1 || port > 65535 {
		return errors.New("PostgreSQL port invalid")
	}
	pool := x509.NewCertPool()
	if !pool.AppendCertsFromPEM(db.Data["ca.crt"]) {
		return errors.New("PostgreSQL CA invalid")
	}
	if len(model.Data["apiKey"]) == 0 {
		return errors.New("model credential missing")
	}
	if cert.Type != core.SecretTypeTLS {
		return errors.New("TLS Secret type invalid")
	}
	pair, e := tls.X509KeyPair(cert.Data["tls.crt"], cert.Data["tls.key"])
	if e != nil {
		return errors.New("TLS key pair invalid")
	}
	leaf, e := x509.ParseCertificate(pair.Certificate[0])
	if e != nil {
		return errors.New("TLS certificate invalid")
	}
	if time.Now().Before(leaf.NotBefore) || time.Now().After(leaf.NotAfter) {
		return errors.New("TLS certificate expired or not yet valid")
	}
	for _, host := range []string{m.Name + "-api." + m.Namespace + ".svc", m.Name + "-api." + m.Namespace + ".svc.cluster.local"} {
		if leaf.VerifyHostname(host) != nil {
			return errors.New("TLS service DNS coverage missing")
		}
	}
	return nil
}

// CABundle validates the optional trust bundle before rolling runtime pods.
func CABundle(secret *core.Secret) error {
	roots := x509.NewCertPool()
	if !roots.AppendCertsFromPEM(secret.Data["ca.crt"]) {
		return errors.New("outbound HTTPS CA bundle invalid")
	}
	return nil
}
