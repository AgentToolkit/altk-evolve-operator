"""Read-only application-wide request outcomes; never memory mutation events.

UTC calendar buckets include the current partial period. Counts are SQL aggregates
across the full scope; only the detail projection is paginated.
"""

from datetime import datetime, timedelta, timezone

from fastapi import HTTPException

from .user_diagnostics import ERROR_CODES, JOB_SCOPE, _has_table, _job_scope

TERMINAL = ("succeeded", "failed", "cancelled", "expired")
ACTIONS = {
    "memory_disabled": "Review memory preferences before submitting another request.",
    "transient_failure": "Check worker and dependency availability.",
    "processing_failed": "Share the job ID and safe error code with the application developer.",
    "attempts_exhausted": "Check worker and dependency availability before resubmitting.",
    "input_expired": "Check worker availability and input retention before resubmitting.",
    "unclassified": "Share the job ID with the application developer for investigation.",
}


def _utcnow():
    return datetime.now(timezone.utc)


def read_status(client, scope, body):
    conn = client.backend.conn
    observed = _utcnow()
    seconds = 3600 if body.hours == 24 else 86400
    period = timedelta(seconds=seconds)
    floor = observed.replace(minute=0, second=0, microsecond=0)
    if seconds == 86400:
        floor = floor.replace(hour=0)
    start = floor - timedelta(hours=body.hours) + period
    starts = [start + i * period for i in range(body.hours * 3600 // seconds)]
    if body.bucket_start is not None and body.bucket_start not in starts:
        raise HTTPException(422, "bucket_start must identify a bucket in this window")
    result = dict(
        available=False,
        observed_at=observed.isoformat(),
        window_start=start.isoformat(),
        window_end=observed.isoformat(),
        bucket_seconds=seconds,
        buckets=[],
        totals=None,
        now=None,
        attention=[],
        details=dict(items=[], total=0, offset=body.offset, limit=body.limit),
    )
    # Repeatable read keeps counts, chart and details on one database snapshot.
    with conn.transaction():
        conn.execute("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY")
        if not _has_table(conn, "evolve_learning_jobs"):
            return result
        params = _job_scope(scope)
        terminal_where = (
            JOB_SCOPE
            + " AND status = ANY(%s) AND finished_at >= %s AND finished_at < %s"
        )
        terminal_params = (*params, list(TERMINAL), start, observed)
        rows = conn.execute(
            "SELECT floor(extract(epoch FROM (finished_at - %s::timestamptz)) / %s)::int, status, count(*) "
            "FROM evolve_learning_jobs WHERE " + terminal_where + " GROUP BY 1,2",
            (start, seconds, *terminal_params),
        ).fetchall()
        buckets = [
            dict(
                start=s.isoformat(),
                end=min(s + period, observed).isoformat(),
                **dict.fromkeys(TERMINAL, 0),
            )
            for s in starts
        ]
        totals = dict.fromkeys(TERMINAL, 0)
        for index, status, count in rows:
            buckets[index][status] = count
            totals[status] += count
        row = conn.execute(
            """SELECT count(*) FILTER (WHERE status='queued'),
            count(*) FILTER (WHERE status='running'),
            count(*) FILTER (WHERE status='retry_wait'),
            extract(epoch FROM (%s::timestamptz - min(accepted_at) FILTER (WHERE status IN ('queued','retry_wait')))),
            count(*) FILTER (WHERE status='running' AND lease_until <= %s)
            FROM evolve_learning_jobs WHERE """
            + JOB_SCOPE,
            (observed, observed, *params),
        ).fetchone()
        now = dict(
            zip(
                (
                    "queued",
                    "running",
                    "retry_wait",
                    "oldest_wait_seconds",
                    "lease_expired",
                ),
                row,
            )
        )
        now["oldest_wait_seconds"] = (
            max(0, float(row[3])) if row[3] is not None else None
        )
        attention = conn.execute(
            "SELECT CASE WHEN error_code = ANY(%s) THEN error_code ELSE 'unclassified' END AS code, "
            "count(*), max(finished_at) FROM evolve_learning_jobs WHERE "
            + terminal_where
            + " AND status <> 'succeeded' GROUP BY 1 ORDER BY count(*) DESC, code",
            (sorted(ERROR_CODES), *terminal_params),
        ).fetchall()
        where, selected = terminal_where, terminal_params
        order = "finished_at DESC, job_id DESC"
        if body.error_code is not None:
            where = (
                terminal_where
                + " AND status <> 'succeeded' AND (CASE WHEN error_code = ANY(%s) THEN error_code ELSE 'unclassified' END) = %s"
            )
            selected = (*terminal_params, sorted(ERROR_CODES), body.error_code)
        elif body.state in TERMINAL:
            where, selected = (
                terminal_where + " AND status=%s",
                (*terminal_params, body.state),
            )
        elif body.state:
            where, selected = JOB_SCOPE + " AND status=%s", (*params, body.state)
            order = "accepted_at DESC, job_id DESC"
        elif body.bucket_start is not None:
            selected = (
                *params,
                list(TERMINAL),
                body.bucket_start,
                min(body.bucket_start + period, observed),
            )
        total = conn.execute(
            "SELECT count(*) FROM evolve_learning_jobs WHERE " + where, selected
        ).fetchone()[0]
        rows = conn.execute(
            """SELECT job_id, scope_json->>'subject_id', evidence->>'conversation_id',
            status, accepted_at, finished_at,
            CASE WHEN error_code = ANY(%s) THEN error_code WHEN error_code IS NOT NULL THEN 'unclassified' END,
            (SELECT count(DISTINCT ref->>'entity_id') FROM jsonb_each(progress) AS processor(key, refs)
             CROSS JOIN LATERAL jsonb_array_elements(processor.refs) AS ref)
            FROM evolve_learning_jobs WHERE """
            + where
            + " ORDER BY "
            + order
            + " LIMIT %s OFFSET %s",
            (sorted(ERROR_CODES), *selected, body.limit, body.offset),
        ).fetchall()
        items = []
        for row in rows:
            item = dict(
                zip(
                    (
                        "job_id",
                        "user_id",
                        "conversation_id",
                        "status",
                        "accepted_at",
                        "finished_at",
                        "error_code",
                        "result_count",
                    ),
                    row,
                )
            )
            for key in ("accepted_at", "finished_at"):
                item[key] = item[key].isoformat() if item[key] else None
            items.append(item)
        result.update(
            available=True,
            buckets=buckets,
            totals=totals,
            now=now,
            attention=[
                dict(
                    error_code=code,
                    count=count,
                    last_occurred_at=last.isoformat(),
                    next_action=ACTIONS[code],
                )
                for code, count, last in attention
            ],
            details=dict(
                items=items, total=total, offset=body.offset, limit=body.limit
            ),
        )
    return result
