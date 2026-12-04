"""Tests for the ESP32 serial controller input translation."""
import threading
import unittest

import pygame

from src.hardware import esp32_serial_controller as esp32


def make_controller():
    """A controller with no serial thread, for feeding lines by hand."""
    controller = esp32.Esp32SerialController.__new__(esp32.Esp32SerialController)
    controller.enabled = True
    controller.deadzone = 0.10
    controller.repeat_delay = 0.36
    controller.repeat_rate = 0.16
    controller._state_lock = threading.Lock()
    controller.buttons = [False] * 4
    controller._prev_buttons = [False] * 4
    controller.axis = {key: False for key in esp32.AXIS_KEYS}
    controller._prev_axis = {key: False for key in esp32.AXIS_KEYS}
    controller._repeat_timers = {key: 0.0 for key in esp32.AXIS_KEYS}
    return controller


class Esp32ParseTests(unittest.TestCase):
    def setUp(self):
        esp32._set_serial_analog(0.0, 0.0)

    def test_buttons_and_direction_become_key_events(self):
        controller = make_controller()
        controller._parse("JOY,60,0,0,1,0,0")

        events = controller.poll_events(0.05)
        keys = [event.key for event in events]
        self.assertIn(pygame.K_BACKSPACE, keys)  # button 2
        self.assertIn(pygame.K_RIGHT, keys)      # stick right

        x, y = esp32.get_serial_analog()
        self.assertAlmostEqual(x, 0.6)
        self.assertAlmostEqual(y, 0.0)

    def test_small_stick_values_are_ignored(self):
        controller = make_controller()
        controller._parse("JOY,5,-4,0,0,0,0")

        self.assertEqual(controller.poll_events(0.05), [])
        self.assertEqual(esp32.get_serial_analog(), (0.0, 0.0))

    def test_protocol_is_case_and_space_tolerant(self):
        controller = make_controller()
        controller._parse(" joy, 40 , -30 ,0,0,0,0")

        x, y = esp32.get_serial_analog()
        self.assertAlmostEqual(x, 0.4)
        self.assertAlmostEqual(y, -0.3)
        keys = [event.key for event in controller.poll_events(0.05)]
        self.assertIn(pygame.K_RIGHT, keys)
        self.assertIn(pygame.K_UP, keys)

    def test_all_four_buttons_map_to_actions(self):
        controller = make_controller()
        controller._parse("JOY,0,0,1,1,1,1")
        keys = [event.key for event in controller.poll_events(0.05)]
        self.assertEqual(
            set(keys),
            {pygame.K_RETURN, pygame.K_BACKSPACE, pygame.K_TAB, pygame.K_p},
        )


if __name__ == "__main__":
    unittest.main()
