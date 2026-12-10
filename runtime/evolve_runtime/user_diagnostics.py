"""Read-only administrative projections from local, trusted application stores.

This is observed activity, not an identity directory. Job queries exclude payloads and source references. Responses exclude content,
arbitrary metadata and exception messages.
"""

from dataclasses import replace

from altk_evolve.preferences import MemoryPreferences

MAX_MEMORIES = 100000
ERROR_CODES = {
    "memory_disabled",
    "transient_failure",
    "processing_failed",
    "attempts_exhausted",
    "input_expired",
}


def _has_table(conn, name):
    return conn.execute("SELECT to_regclass(%s)", (name,)).fetchone()[0] is not None


def _job_scope(scope):
    return (scope.tenant_id, scope.namespace_id, scope.application_id)


JOB_SCOPE = """scope_json->>'tenant_id'=%s AND scope_json->>'namespace_id'=%s
    AND scope_json->>'application_id'=%s"""


def _memories(client, scope):
    rows = client.scan_entities(
        scope.namespace_id,
        filters={"metadata.agent_id": scope.application_id},
        limit=MAX_MEMORIES,
    )
    counts = {}
    ids = {}
    for entity in rows:
        metadata = entity.metadata or {}
        if (
            entity.type == "trajectory"
            or metadata.get("agent_id") != scope.application_id
        ):
            continue
        if metadata.get("tenant_id", scope.tenant_id) != scope.tenant_id:
            continue
        owner = metadata.get("user_id") or metadata.get("owner_id")
        if isinstance(owner, str) and owner:
            counts[owner] = counts.get(owner, 0) + 1
            ids.setdefault(owner, set()).add(entity.id)
    return counts, len(rows) == MAX_MEMORIES, ids


def list_users(client, scope, body):
    from altk_evolve.frontend.mcp.mcp_server import _decode_cursor, _encode_cursor

    conn = client.backend.conn
    memories, truncated, current_ids = _memories(client, scope)
    users = {
        owner: {"user_id": owner, "memory_count": count, "learning_job_count": 0}
        for owner, count in memories.items()
    }

    def user(subject):
        return users.setdefault(
            subject, {"user_id": subject, "memory_count": 0, "learning_job_count": 0}
        )

    conversation_users = set()
    if _has_table(conn, "evolve_learning_jobs"):
        rows = conn.execute(
            "SELECT scope_json->>'subject_id', COUNT(*) FROM evolve_learning_jobs WHERE "
            + JOB_SCOPE
            + " GROUP BY scope_json->>'subject_id'",
            _job_scope(scope),
        ).fetchall()
        for subject, count in rows:
            if subject:
                user(subject)["learning_job_count"] = count
        if body.query:
            conversation_users = {
                row[0]
                for row in conn.execute(
                    "SELECT DISTINCT scope_json->>'subject_id' FROM evolve_learning_jobs WHERE "
                    + JOB_SCOPE
                    + " AND evidence->>'conversation_id'=%s",
                    (*_job_scope(scope), body.query),
                ).fetchall()
            }
    if _has_table(conn, "evolve_memory_preferences"):
        for (subject,) in conn.execute(
            "SELECT subject_id FROM evolve_memory_preferences WHERE namespace_id=%s AND application_id=%s AND subject_id<>''",
            (scope.namespace_id, scope.application_id),
        ).fetchall():
            user(subject)
    items = [
        value
        for subject, value in sorted(users.items())
        if not body.query
        or body.query.casefold() in subject.casefold()
        or subject in conversation_users
    ]
    for item in items:
        if item["user_id"] in conversation_users:
            item["matched_conversation_id"] = body.query
    offset = _decode_cursor(body.cursor)
    end = offset + body.limit
    return {
        "items": items[offset:end],
        "total": len(items),
        "next_cursor": _encode_cursor(end) if end < len(items) else None,
        "truncated": truncated,
        "lookup": "user_id_or_conversation_id",
    }


def read_user(client, scope, body):
    conn = client.backend.conn
    target = replace(scope, subject_id=body.user_id)
    prefs = (
        MemoryPreferences(conn, initialize=False).get(
            scope.namespace_id, scope.application_id, body.user_id
        )
        if _has_table(conn, "evolve_memory_preferences")
        else dict(
            instance_enabled=True,
            user_enabled=True,
            effective_enabled=True,
            instance_revision=0,
            user_revision=0,
        )
    )
    memories, truncated, current_ids = _memories(client, scope)
    jobs, total = [], 0
    if _has_table(conn, "evolve_learning_jobs"):
        where = JOB_SCOPE + " AND scope_key=%s"
        params = (*_job_scope(scope), target.key)
        if body.conversation_id:
            where += " AND evidence->>'conversation_id'=%s"
            params += (body.conversation_id,)
        total = conn.execute(
            "SELECT COUNT(*) FROM evolve_learning_jobs WHERE " + where, params
        ).fetchone()[0]
        rows = conn.execute(
            """SELECT job_id,status,accepted_at,finished_at,profile_id,profile_revision,
            attempts,error_code,progress,evidence_results,evidence->>'conversation_id'
            FROM evolve_learning_jobs WHERE """
            + where
            + " ORDER BY accepted_at DESC,job_id DESC LIMIT %s",
            (*params, body.limit),
        ).fetchall()
        for row in rows:
            (
                job_id,
                status,
                accepted,
                finished,
                profile,
                revision,
                attempts,
                error,
                progress,
                states,
                conversation,
            ) = row
            ids = {ref["entity_id"] for refs in progress.values() for ref in refs}
            categories = {
                "verified"
                if states.get(key) == "verified"
                else "pending_evidence"
                if states.get(key, "pending") == "pending"
                else "withdrawn"
                for key in ids
            }
            result_status = (
                next(iter(categories))
                if len(categories) == 1
                else "mixed"
                if categories
                else "empty"
                if status == "succeeded"
                else "pending_evidence"
            )
            prefix = "personal-" + target.key + "-"
            jobs.append(
                dict(
                    job_id=job_id,
                    status=status,
                    accepted_at=accepted.isoformat(),
                    finished_at=finished.isoformat() if finished else None,
                    profile_id=profile.removeprefix(prefix),
                    profile_revision=revision,
                    attempts=attempts,
                    error_code=error
                    if error in ERROR_CODES
                    else "unclassified"
                    if error
                    else None,
                    result_count=len(ids),
                    present_result_count=None
                    if truncated
                    else len(ids & current_ids.get(body.user_id, set())),
                    missing_result_count=None
                    if truncated
                    else len(ids - current_ids.get(body.user_id, set())),
                    pending_result_count=sum(
                        states.get(key, "pending") == "pending" for key in ids
                    ),
                    withdrawn_result_count=sum(
                        states.get(key, "pending") not in {"pending", "verified"}
                        for key in ids
                    ),
                    result_status=result_status,
                    conversation_id=conversation,
                )
            )
    findings = []

    def finding(code, message, action):
        findings.append(dict(code=code, message=message, next_action=action))

    if not prefs["instance_enabled"]:
        finding(
            "application_memory_off",
            "Application memory is currently off; this does not establish the cause of earlier outcomes.",
            "Review the application memory preference with its administrator.",
        )
    if not prefs["user_enabled"]:
        finding(
            "user_memory_off",
            "This user's memory is currently off; this does not establish the cause of earlier outcomes.",
            "Ask the user to review their memory preference.",
        )
    if not total:
        finding(
            "no_submissions",
            "No processing requests were found in the available history for this user and conversation filter.",
            "Check the agent's submission integration and exact user and conversation identifiers.",
        )
    if jobs:
        latest = jobs[0]
        status = latest["status"]
        messages = {
            "queued": (
                "queued",
                "The latest submission is queued.",
                "Check learning worker health if it remains queued.",
            ),
            "running": (
                "processing",
                "The latest submission is processing.",
                "Wait for completion; check worker health if it stalls.",
            ),
            "retry_wait": (
                "retry_wait",
                "The latest submission is waiting for a retry.",
                "Review the safe error code and worker health.",
            ),
            "failed": (
                "failed",
                "The latest submission failed; the receipt does not establish a more specific root cause.",
                "Share the job ID, profile ID and safe error code with the application developer.",
            ),
            "cancelled": (
                "cancelled",
                "The latest submission was cancelled.",
                "Review submission and cancellation activity with the application developer.",
            ),
            "expired": (
                "expired",
                "The latest submission expired.",
                "Check worker availability and input retention settings before resubmitting.",
            ),
        }
        if status in messages:
            finding(*messages[status])
        if latest["error_code"] == "memory_disabled":
            finding(
                "submission_memory_disabled",
                "The latest job receipt records memory_disabled.",
                "Review memory preferences before submitting a new learning request.",
            )
        if status == "succeeded":
            if latest["result_count"]:
                if latest["missing_result_count"]:
                    finding(
                        "results_missing",
                        "Some results from the latest completed request are not in this user's current memories. The available records do not explain why.",
                        "Ask the application developer to check memory retention and removal history for this request.",
                    )
                elif latest["present_result_count"] is None:
                    finding(
                        "result_presence_unknown",
                        "The latest request recorded results, but the memory inventory is incomplete.",
                        "Ask the application developer to check whether this request's results are still stored.",
                    )
                else:
                    finding(
                        "completed_with_results",
                        "The latest completed request's results are still stored. Their evidence status determines whether they can be used.",
                        "Review the evidence status of these memories.",
                    )
                if latest["pending_result_count"]:
                    finding(
                        "results_pending_evidence",
                        "Some recorded results are awaiting evidence verification.",
                        "Check the connected conversation source and verification progress.",
                    )
                if latest["withdrawn_result_count"]:
                    finding(
                        "results_withdrawn",
                        "Some recorded results are marked withdrawn in the request history.",
                        "Review the evidence status and source availability with the application developer.",
                    )
            else:
                finding(
                    "completed_without_results",
                    "The latest completed job produced no recorded memory results.",
                    "Review the processing profile and input suitability with the application developer; completion does not guarantee extraction.",
                )
    return dict(
        user_id=body.user_id,
        preferences=prefs,
        memory_count=memories.get(body.user_id, 0),
        learning_job_count=total,
        jobs=jobs,
        findings=findings,
        truncated=truncated or total > len(jobs),
    )
