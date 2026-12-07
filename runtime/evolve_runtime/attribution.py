"""Content-free, scoped, idempotent receipts of memory supplied to a model."""

import hashlib
import json
from datetime import UTC, datetime

from fastapi import HTTPException


class AttributionStore:
    def __init__(self, connect):
        self.connect = connect
        with connect() as conn, conn.transaction():
            conn.execute(
                "SELECT pg_advisory_xact_lock(hashtextextended(%s,0))",
                ("evolve.runtime.attribution.schema",),
            )
            conn.execute("""CREATE TABLE IF NOT EXISTS evolve_runtime_attribution (
                scope_key TEXT NOT NULL, event_id TEXT NOT NULL, digest TEXT NOT NULL,
                receipt JSONB NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
                PRIMARY KEY(scope_key,event_id))""")

    def record(self, scope, request, entities):
        values = request.model_dump()
        digest = hashlib.sha256(
            json.dumps(values, sort_keys=True, separators=(",", ":")).encode()
        ).hexdigest()
        receipt = {**values, "recorded_at": datetime.now(UTC).isoformat()}
        with self.connect() as conn, conn.transaction():
            conn.execute(
                """INSERT INTO evolve_runtime_attribution(scope_key,event_id,digest,receipt)
                VALUES (%s,%s,%s,%s::jsonb) ON CONFLICT DO NOTHING""",
                (scope.key, request.event_id, digest, json.dumps(receipt)),
            )
            row = conn.execute(
                "SELECT digest,receipt FROM evolve_runtime_attribution WHERE scope_key=%s AND event_id=%s",
                (scope.key, request.event_id),
            ).fetchone()
            if row[0] != digest:
                raise HTTPException(409, "Attribution event identity conflicts")
            return row[1]

    def list(self, scope, limit=100):
        with self.connect() as conn:
            rows = conn.execute(
                "SELECT receipt FROM evolve_runtime_attribution WHERE scope_key=%s ORDER BY created_at DESC LIMIT %s",
                (scope.key, limit),
            ).fetchall()
        return {"items": [row[0] for row in rows]}
