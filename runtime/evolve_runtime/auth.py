"""OIDC verification with fixed trusted discovery and bounded key caching.

No token-provided URLs are fetched. Verified claims are mapped to host scope;
caller-supplied namespace/user/agent selectors are never used.
"""
from dataclasses import dataclass
from threading import Lock
from time import monotonic
from urllib.parse import urlparse

import httpx
import jwt


class AuthenticationError(Exception):
    """Intentionally contains no token, subject, or upstream error text."""


@dataclass(frozen=True)
class Principal:
    subject: str
    permissions: frozenset[str]


class OIDCVerifier:
    def __init__(self, issuer: str, audiences: list[str], tenant: str, *, transport=None, clock=monotonic):
        parsed = urlparse(issuer)
        if parsed.scheme != "https" or not parsed.hostname or parsed.username or parsed.query or parsed.fragment:
            raise ValueError("invalid issuer")
        if not audiences or not all(audiences) or not tenant:
            raise ValueError("tenant and audiences required")
        self.issuer, self.audiences, self.tenant = issuer, audiences, tenant
        self.client = httpx.Client(transport=transport, timeout=5, follow_redirects=False)
        self.clock, self.keys, self.expires, self.last_attempt = clock, {}, 0, float("-inf")
        self.lock = Lock()

    def close(self):
        self.client.close()

    def _json(self, url):
        with self.client.stream("GET", url) as response:
            response.raise_for_status()
            content = bytearray()
            for chunk in response.iter_bytes():
                content.extend(chunk)
                if len(content) > 256_000:
                    raise AuthenticationError()
        import json
        return json.loads(content)

    def _refresh(self):
        # Throttle unknown-kid refreshes so attackers cannot force per-request I/O.
        now = self.clock()
        if now - self.last_attempt < 10:
            return
        self.last_attempt = now
        discovery = self._json(self.issuer.rstrip("/") + "/.well-known/openid-configuration")
        if discovery.get("issuer") != self.issuer:
            raise AuthenticationError()
        uri = discovery.get("jwks_uri", "")
        # Initial host permits same-origin JWKS only. Cross-origin issuers require
        # an explicit reviewed allowlist, not implicit trust in redirects.
        source, target = urlparse(self.issuer), urlparse(uri)
        if target.scheme != "https" or target.netloc != source.netloc or target.username or target.fragment:
            raise AuthenticationError()
        keys = {}
        for entry in self._json(uri).get("keys", []):
            kid = entry.get("kid")
            if entry.get("kty") != "RSA" or entry.get("use", "sig") != "sig" or entry.get("alg", "RS256") != "RS256":
                continue
            if not isinstance(kid, str) or not kid or kid in keys:
                raise AuthenticationError()
            key = jwt.PyJWK.from_dict(entry, algorithm="RS256").key
            if key.key_size < 2048:
                raise AuthenticationError()
            keys[kid] = key
        if not keys:
            raise AuthenticationError()
        self.keys, self.expires = keys, now + 300

    def verify(self, token: str, required: str) -> Principal:
        try:
            if len(token) > 16384:
                raise AuthenticationError()
            header = jwt.get_unverified_header(token)
            if header.get("alg") != "RS256" or header.get("crit") or any(k in header for k in ("jku", "x5u", "jwk")):
                raise AuthenticationError()
            kid = header.get("kid")
            if not isinstance(kid, str) or not kid:
                raise AuthenticationError()
            with self.lock:
                if self.clock() >= self.expires or kid not in self.keys:
                    self._refresh()
                if self.clock() >= self.expires or kid not in self.keys:
                    raise AuthenticationError()
                key = self.keys[kid]
            claims = jwt.decode(token, key, algorithms=["RS256"], issuer=self.issuer,
                                audience=self.audiences, options={"require": ["exp", "iss", "aud", "sub"]})
            subject = claims["sub"]
            if not isinstance(subject, str) or not subject.strip() or subject.strip() in {"default", "default_user"}:
                raise AuthenticationError()
            if claims.get("evolve_tenant") != self.tenant or not isinstance(claims.get("scope"), str):
                raise AuthenticationError()
            permissions = frozenset(claims["scope"].split())
            if required not in permissions:
                raise AuthenticationError()
            return Principal(subject, permissions)
        except Exception:
            raise AuthenticationError("Invalid or unauthorized credential") from None
