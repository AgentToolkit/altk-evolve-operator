"""Supervisor adapter for administrator-configured source ingestion."""


class IngestionService:
    def __init__(self, source, store, learning, evidence):
        self.source, self.store, self.learning = source, store, learning
        self.ingestor = None
        self.evidence = evidence

    def initialize(self, *, client):
        from altk_evolve.learning.sources import SourceIngestor

        self.ingestor = SourceIngestor(
            self.source,
            self.store,
            self.learning,
            client,
            deletion_confirmer=self.confirmer(client),
            correction_handler=self.correction_handler(client),
        )

    def correction_handler(self, client):
        def correct(
            scope,
            source_id,
            conversation_id,
            source_ref,
            invalidated_digests,
            on_change,
        ):
            return self.evidence.confirm_correction(
                scope,
                source_id,
                conversation_id,
                source_ref,
                invalidated_digests=invalidated_digests,
                client=client,
                on_change=on_change,
            )

        return correct

    def confirmer(self, client):
        def confirm(operation):
            from altk_evolve.learning import LearningScope

            scope = LearningScope(**operation["scope_json"])
            for root in operation["roots"]:

                def receipt(conn, root=root):
                    self.store.write_deletion(
                        conn,
                        self.source.config.source_id,
                        scope,
                        root["id"],
                        root["sessionId"],
                        operation["operation_id"],
                    )

                self.evidence.confirm_deletion(
                    scope,
                    self.source.config.source_id,
                    root["sessionId"],
                    source_ref=root["id"],
                    client=client,
                    on_delete=receipt,
                )
            self.store.confirm_deletion(operation)

        return confirm

    def run_once(self, worker_id, *, client):
        return self.ingestor.run_once(worker_id)

    def health(self):
        state = self.store.state(self.source.config.source_id) or {}
        return {
            "source_id": self.source.config.source_id,
            "checked_at": state.get("checked_at"),
            "error_code": state.get("error_code"),
            "next_at": state.get("next_at"),
        }
