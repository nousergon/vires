"""Bearer-JWT verification against the shared nousergon-auth identity service.

Vires no longer owns login. The shared service
(https://github.com/nousergon/nousergon-auth, deployed at
``settings.auth_base_url``) authenticates users and mints short-lived JWTs
(better-auth ``jwt`` plugin: EdDSA/Ed25519, 15-minute expiry, payload
``{sub: <identity user id>, email}``, ``iss`` and ``aud`` both equal to the
service's base URL). This module verifies those tokens locally against the
service's published JWKS — cached by ``PyJWKClient``, so there is no
per-request round-trip to the identity service.
"""

from __future__ import annotations

from dataclasses import dataclass
from functools import lru_cache

import jwt
from jwt import PyJWKClient

from api.config import get_settings

# better-auth's jwt plugin signs with EdDSA (crv Ed25519) unless explicitly
# reconfigured — pinned, not negotiated, so a downgrade to a weaker alg in a
# forged token header is rejected outright.
ALGORITHMS = ["EdDSA"]


class IdentityTokenError(Exception):
    """The presented bearer token failed verification (bad signature, expired,
    wrong issuer/audience or malformed)."""


class IdentityServiceError(Exception):
    """The JWKS could not be fetched or read, so nobody can say whether the token is good."""


@dataclass(frozen=True)
class IdentityClaims:
    """The verified identity the shared service vouches for."""

    sub: str  # nousergon-auth's stable user.id — what identity_user_id stores
    email: str | None


@lru_cache
def _jwk_client() -> PyJWKClient:
    s = get_settings()
    return PyJWKClient(
        f"{s.auth_base_url}/api/auth/jwks",
        cache_keys=True,
        lifespan=s.auth_jwks_cache_seconds,
        # Identify ourselves: PyJWKClient's default urllib User-Agent
        # ("Python-urllib/3.x") is rejected with a 403 by Cloudflare's Browser
        # Integrity Check in front of auth.nousergon.ai (found live 2026-07-11).
        # A service-identifying UA is correct HTTP hygiene AND passes the edge
        # without weakening it.
        headers={"User-Agent": "vires-api/1.0 (+https://vires.nousergon.ai)"},
    )


def verify_identity_token(token: str) -> IdentityClaims:
    """Verify a nousergon-auth JWT and return its claims.

    Raises :class:`IdentityTokenError` for a bad token (callers answer 401) and
    :class:`IdentityServiceError` without usable keys (503).
    Verification is strict: signature (Ed25519 via JWKS), ``exp``, ``iss``, and ``aud``
    are all enforced.
    """
    s = get_settings()
    expected = s.auth_jwt_audience or s.auth_base_url
    try:
        signing_key = _jwk_client().get_signing_key_from_jwt(token)
        claims = jwt.decode(
            token,
            signing_key.key,
            algorithms=ALGORITHMS,
            issuer=s.auth_base_url,
            audience=expected,
            options={"require": ["exp", "sub"]},
        )
    except (jwt.PyJWKClientConnectionError, jwt.PyJWKSetError) as e:
        raise IdentityServiceError from e
    except jwt.PyJWTError as e:
        raise IdentityTokenError(str(e)) from e

    email = claims.get("email")
    return IdentityClaims(
        sub=str(claims["sub"]),
        email=email.lower() if isinstance(email, str) else None,
    )
