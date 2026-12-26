import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from mac_window_id import pick_window  # noqa: E402


def win(num, pid, layer, w, h):
    return {"kCGWindowNumber": num, "kCGWindowOwnerPID": pid, "kCGWindowLayer": layer,
            "kCGWindowBounds": {"Width": w, "Height": h}}


class PickWindowTests(unittest.TestCase):
    def test_filters_pid_and_layer_and_takes_largest(self):
        windows = [win(1, 10, 0, 100, 100), win(2, 11, 0, 3000, 3000), win(3, 10, 25, 2000, 40),
                   win(4, 10, 0, 1440, 928)]
        self.assertEqual(pick_window(windows, 10)["kCGWindowNumber"], 4)

    def test_none_when_absent(self):
        self.assertIsNone(pick_window([win(1, 11, 0, 10, 10)], 10))
        self.assertIsNone(pick_window([], 10))
        self.assertIsNone(pick_window([win(1, 10, 0, 0, 0)], 10))


if __name__ == "__main__":
    unittest.main()
