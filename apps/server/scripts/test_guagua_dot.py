"""Check CLI response handling without opening a socket or loading credentials."""
from pathlib import Path
import runpy
import unittest
from unittest.mock import patch
import io
import json


cli = runpy.run_path(str(Path(__file__).with_name("guagua-dot")))
receipt = cli["receipt"]
work = {"requestId": "original", "projectScope": "general", "goal": "inspect"}
accepted = {
    "requestId": "original",
    "workRequestId": "work-1",
    "threadId": "manager",
    "projectScope": "general",
    "deliveryToken": "correlation-id",
    "createdAt": "2026-12-23T00:00:00Z",
    "status": "accepted",
}


class ReceiptTest(unittest.TestCase):
    def test_work_receipt_must_match_submission(self):
        for mismatch in ({"requestId": "other"}, {"projectScope": "other"},
                         {"taskId": "other"}, {"threadId": None}, {"status": "running"}):
            with self.subTest(mismatch=mismatch):
                self.assertIsNone(receipt("work_request", work, {**accepted, **mismatch}))

    def test_bound_results_and_acknowledgements(self):
        keys = {key: accepted[key] for key in ("workRequestId", "requestId", "deliveryToken")}
        done = {**accepted, "executionConfirmed": True, "status": "succeeded", "deliveryAcknowledged": False,
                "summary": "Commit 2e2d6f6512"}
        self.assertEqual(receipt("status", {"requestId": "original"}, done), done)
        self.assertEqual(receipt("work_request", work, done), done)
        self.assertEqual(receipt("watch", keys, done), done)
        for bad in ({"deliveryAcknowledged": True}, {"deliveryAcknowledged": 0},
                    {"summary": "Bearer private"}, {"executionConfirmed": False},
                    {"summary": "Commit 1234567890"}, {"summary": "Commit abcdefabcd"},
                    {"status": "waiting"}, {"deliveryToken": "wrong"}, {"requestId": "other"}):
            self.assertIsNone(receipt("watch", keys, {**done, **bad}))

    def test_ack_checks_all_identifiers_and_never_infers_delivery(self):
        keys = {key: accepted[key] for key in ("workRequestId", "requestId", "deliveryToken")}
        ack = {**keys, "deliveryAcknowledged": True}
        self.assertEqual(receipt("ack", keys, ack), ack)
        for bad in ({"deliveryAcknowledged": 1}, {"deliveryAcknowledged": False},
                    {"deliveryToken": "other"}, {"requestId": "other"}, {"workRequestId": "other"},
                    {"summary": "unexpected"}):
            self.assertIsNone(receipt("ack", keys, {**ack, **bad}))
        for invalid in (True, 0, "false", None):
            self.assertIsNone(receipt("status", {"requestId": "original"},
                                      {**accepted, "deliveryAcknowledged": invalid}))

    def test_watch_only_repeats_pending_reads(self):
        keys = {key: accepted[key] for key in ("workRequestId", "requestId", "deliveryToken")}
        invoke = cli["invoke"]
        with patch.dict(invoke.__globals__) as env, patch("sys.argv", ["guagua-dot", "watch"]), \
                patch("sys.stdin", io.TextIOWrapper(io.BytesIO(json.dumps(keys).encode()))), \
                patch("time.sleep") as sleep:
            responses = iter([{"pending": True}, {"alreadyReported": True}])
            calls = []

            def exchange(action, payload):
                calls.append((action, payload))
                return next(responses)

            env["exchange"] = exchange
            self.assertEqual(invoke(), {"alreadyReported": True})
            self.assertEqual(calls, [("watch", keys)] * 2)
            sleep.assert_called_once_with(3)

    def test_status_checks_the_requested_key(self):
        for key in ("workRequestId", "requestId"):
            self.assertEqual(receipt("status", {key: accepted[key]}, accepted), accepted)
            self.assertIsNone(receipt("status", {key: "wrong"}, accepted))
        self.assertIsNone(receipt("status", {"workRequestId": "work-1"},
                                  {"taskId": "work-1", "requestId": "original", "status": "running"}))

    def test_unexpected_fields_and_errors_are_never_echoed(self):
        extra = {"auth": "private", "payload": work}
        self.assertEqual(receipt("work_request", work, {**accepted, **extra}), accepted)
        self.assertIsNone(receipt("work_request", work, {"error": "private"}))
        error = {"error": "production_blocked"}
        self.assertEqual(receipt("work_request", work, {**error, **extra}), error)

    def test_redacted_rejection_status_must_match_request_id(self):
        denied = {
            "error": "production_blocked", "requestId": "original",
            "rejectedAt": "2026-12-23T00:00:00.000Z",
        }
        self.assertEqual(receipt("status", {"requestId": "original"},
                                 {**denied, "payload": work, "auth": "private"}), denied)
        self.assertIsNone(receipt("status", {"requestId": "wrong"}, denied))
        self.assertIsNone(receipt("status", {"workRequestId": "original"}, denied))
        self.assertIsNone(receipt("status", {"requestId": "original"},
                                  {**denied, "rejectedAt": "private"}))
        self.assertEqual(receipt("work_request", work, denied), {"error": "production_blocked"})

    def test_feishu_refusal_filters_extra_fields_and_mismatched_status(self):
        denied = {
            "error": "feishu_blocked", "requestId": "original",
            "rejectedAt": "2026-12-24T00:00:00.000Z",
        }
        extra = {**denied, "auth": "private", "payload": work}
        self.assertEqual(receipt("work_request", work, extra), {"error": "feishu_blocked"})
        self.assertEqual(receipt("status", {"requestId": "original"}, extra), denied)
        self.assertIsNone(receipt("status", {"requestId": "different"}, extra))
        self.assertIsNone(receipt("status", {"taskId": "original"}, extra))

    def test_historical_status_is_readable_without_promoting_it_to_voice_work(self):
        legacy = {**accepted, "status": "completed"}
        del legacy["threadId"]
        self.assertEqual(receipt("status", {"requestId": "original"}, legacy), legacy)
        self.assertIsNone(receipt("work_request", work, legacy))


if __name__ == "__main__":
    unittest.main()
