"""Check CLI response handling without opening a socket or loading credentials."""
from pathlib import Path
import runpy
import unittest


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
