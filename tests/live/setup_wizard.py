"""Drive the installed CLI in a fresh PTY against Java 26.3 and local Ollama."""
import json
import os
from pathlib import Path
import time

import pexpect

home = Path(os.environ["AGENTCRAFT_TEST_HOME"]).resolve()
home.mkdir(mode=0o700, parents=True, exist_ok=True)
if any(home.iterdir()):
    raise RuntimeError("Use an empty AGENTCRAFT_TEST_HOME")
binary = os.environ["AC_BIN"]
bot = os.getenv("AC_NAME", "Marble")
port = os.getenv("AC_GAME_PORT", "25565")
control = os.getenv("AC_PORT", "18646")


def launch():
    return pexpect.spawn(binary, ["--home", str(home), "setup"],
                         env={**os.environ, "TERM": "xterm-256color"},
                         encoding="utf-8", dimensions=(38, 115), timeout=30)


def step(message, answer="", *, replace=False, timeout=30):
    print(message, flush=True)
    cli.expect_exact(message, timeout=timeout)
    # Allow Clack to enter raw mode before sending cursor/control keys.
    time.sleep(0.12)
    if replace:
        cli.send("\x7f" * 12)
        time.sleep(0.1)
    if answer:
        cli.send(answer)
        time.sleep(0.12)
    if answer not in ("y", "n"):
        cli.send("\r")


with launch() as cli:
    step("Interface language")
    step("Server address")
    step("Port (", port, replace=True)
    step("Game version")
    step("Minecraft sign-in")
    step("Bot name", bot)
    step("Provider", "\x1b[B")
    step("API endpoint")
    step("Use an API key", "n")
    step("Model ID")
    step("Model supports tool calls", "y")
    step("Model accepts images", "y")
    step("Context tokens", "32768", replace=True)
    step("Test model with", "y")
    step("Model timeout", "1200", replace=True, timeout=180)
    step("Play style")
    step("Restore conversation", "y")
    step("Autonomous missions", "y")
    step("Mission guidance")
    step("Start with Agentcraft", "y")
    step("Share replies", "n")
    step("Fair Play")
    step("Spatial and", "y")
    step("Share chunks", "n")
    step("Native vision", "n")
    step("Local 3D", "n")
    step("Web dashboard", "y")
    step("Control port", control, replace=True)
    step("Open browser", "n")
    step("Save changes", "y")
    cli.expect_exact("Ready. Run")
    cli.expect(pexpect.EOF)
assert cli.exitstatus == 0
config = home / "config.json"
before = config.read_bytes()
data = json.loads(before)
assert data["settings"]["port"] == int(port)
assert data["settings"]["mindserver_port"] == int(control)
assert data["profiles"][0]["name"] == bot
assert data["profiles"][0]["model"]
assert data["profiles"][0]["autonomous"]
with launch() as cli:
    cli.expect_exact("Interface language")
    time.sleep(0.2)
    cli.sendcontrol("c")
    cli.expect(pexpect.EOF)
assert cli.exitstatus == 130
assert config.read_bytes() == before
print("Setup and cancellation passed")
