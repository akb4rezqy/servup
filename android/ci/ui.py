"""Drives the qa build on an emulator like a person would, and checks what the panel received."""
import os
import re
import subprocess
import sys
import time
import xml.etree.ElementTree as ET

APP = "io.github.akb4rezqy.servup.qa"
OUT = sys.argv[1]
LOG = os.environ["MOCK_LOG"]
shots = 0


def adb(*args, check=True):
    return subprocess.run(["adb", *args], check=check, capture_output=True, timeout=60).stdout


def shell(command):
    return adb("shell", command, check=False).decode(errors="replace")


def nodes():
    for _ in range(4):
        shell("rm -f /sdcard/ui.xml; uiautomator dump /sdcard/ui.xml")
        text = shell("cat /sdcard/ui.xml")
        if text.startswith("<?xml"):
            return [node.attrib for node in ET.fromstring(text).iter("node")]
        time.sleep(0.5)
    return []


def label(node):
    return node.get("text") or node.get("content-desc") or ""


def center(node):
    left, top, right, bottom = map(int, re.findall(r"\d+", node["bounds"]))
    return (left + right) // 2, (top + bottom) // 2


def look(text, exact=True):
    found = [node for node in nodes() if (label(node) == text if exact else text in label(node))]
    # The last match is the one on top: a dialog button after the text behind it.
    return found[-1] if found else None


def crash_check():
    log = adb("logcat", "-d", "-b", "crash").decode(errors="replace")
    if APP in log:
        raise AssertionError("The app crashed:\n" + log[-6000:])


def wait(text, exact=True, seconds=20):
    end = time.time() + seconds
    while time.time() < end:
        node = look(text, exact)
        if node:
            return node
        time.sleep(0.4)
    crash_check()
    raise AssertionError(f"Not on screen: {text!r}. Visible: {[label(n) for n in nodes() if label(n)]}")


def tap(text, exact=True):
    x, y = center(wait(text, exact))
    shell(f"input tap {x} {y}")
    time.sleep(0.6)


def scroll_to(text, exact=True, tries=9):
    before = None
    for _ in range(tries):
        node = look(text, exact)
        if node:
            _, y = center(node)
            # Keep clear of the navigation bar, unless the page ends here.
            if y < height * 0.86 or y == before:
                return node
            before = y
        shell(f"input swipe {width // 2} {int(height * .7)} {width // 2} {int(height * .4)} 350")
        time.sleep(0.5)
    raise AssertionError(f"Not found while scrolling: {text!r}. Visible: {[label(n) for n in nodes() if label(n)]}")


def scroll_tap(text, exact=True):
    x, y = center(scroll_to(text, exact))
    shell(f"input tap {x} {y}")
    time.sleep(0.6)


def fields():
    return [node for node in nodes() if node.get("class") == "android.widget.EditText"]


def fill(index, text):
    x, y = center(fields()[index])
    shell(f"input tap {x} {y}")
    time.sleep(0.5)
    shell("input text " + "'" + text.replace(" ", "%s") + "'")
    time.sleep(0.4)


def back():
    shell("input keyevent 4")
    time.sleep(0.6)


def hide_keyboard():
    if "mInputShown=true" in shell("dumpsys input_method"):
        back()


def shot(name):
    global shots
    shots += 1
    time.sleep(0.4)
    with open(f"{OUT}/{shots:02d}-{name}.png", "wb") as file:
        file.write(adb("exec-out", "screencap", "-p"))


def received(pattern, seconds=8):
    end = time.time() + seconds
    while time.time() < end:
        with open(LOG) as file:
            if re.search(pattern, file.read()):
                return
        time.sleep(0.3)
    raise AssertionError(f"The panel never received {pattern!r}")


def start():
    shell(f"am start -W -n {APP}/io.github.akb4rezqy.servup.MainActivity")


def tab(name, marker, exact=False):
    """Opens one screen of the server, checks it shows its data, and goes back."""
    scroll_tap(name)
    wait(marker, exact)
    shot(name.lower())


def step(name, action):
    print(f"- {name}", flush=True)
    action()
    crash_check()


def network():
    """A fresh emulator says it has booted before its network is up."""
    for _ in range(60):
        if "yes" in shell("nc -z -w 2 10.0.2.2 5011 && echo yes"):
            return
        time.sleep(1)
    raise AssertionError("The emulator cannot reach the mock panel.")


def login():
    start()
    wait("Sign in to Servup")
    shot("login")
    # A new install knows no panel yet.
    address = "http://10.0.2.2:5011"
    for _ in range(4):
        fill(0, address)
        typed = fields()[0].get("text")
        if typed == address:
            break
        # A busy emulator can drop a key press.
        print(f"  typed {typed!r}, trying again", flush=True)
        shell("input keyevent 123" + " 67" * 30)
    assert typed == address, typed
    hide_keyboard()
    wait("Not encrypted.", exact=False)
    shot("login-http")
    fill(1, "wrong-password")
    hide_keyboard()
    tap("Sign in")
    wait("Incorrect password.")
    # The end of the field, then enough deletes for the wrong password.
    x, y = center(fields()[1])
    shell(f"input tap {x} {y}; input keyevent 123" + " 67" * 20)
    fill(1, "correct-horse")
    hide_keyboard()
    tap("Sign in")
    wait("web-01")
    wait("Connection timed out.")
    shot("servers")


def stays_signed_in():
    shell(f"am force-stop {APP}")
    start()
    wait("web-01")


def server_home():
    tap("web-01")
    wait("Ubuntu 24.04.1 LTS", exact=False)
    shot("server")


def monitoring():
    tab("Monitoring", "CPU")
    x, y = width // 2, int(height * 0.35)
    shell(f"input swipe {x - 150} {y} {x + 150} {y} 600")
    scroll_to("Downtime")
    shot("monitoring-end")
    back()


def logs():
    tab("Logs", "Follow live")
    tap("Load")
    wait("nginx[812]: ready", exact=False)
    tap("Follow live")
    wait("live line", exact=False)
    shot("logs-live")
    tap("Stop live")
    back()


def copilot():
    tab("Copilot", "Why is memory usage high?")
    tap("Why is memory usage high?")
    wait("Approve")
    shot("copilot-proposal")
    tap("Approve")
    wait("Run this destructive command?")
    shot("copilot-confirm")
    tap("Run it")
    wait("is running again", exact=False)
    shot("copilot-done")
    received(r'proposals/p1/approve \{"confirm":true\}')
    received(r'copilot/chat \{"continue":true')
    back()


def terminal():
    scroll_tap("Terminal")
    wait("Connected")
    time.sleep(1)
    shell("input text 'uptime'; input keyevent 66")
    received(r'"data":"\\r"')
    shot("terminal")
    tap("Ctrl")
    shell("input text c")
    received(r'"data":"\\u0003"')
    hide_keyboard()
    back()


def files():
    tab("Files", "nginx.conf", exact=True)
    tap("nginx.conf")
    # The editor scrolls, so Android does not report it as a plain text field.
    x, y = center(wait("listen 80;", exact=False))
    shell(f"input tap {x} {y}")
    time.sleep(0.5)
    shell("input text x")
    hide_keyboard()
    shot("file-editor")
    tap("Save")
    wait("Saved.")
    received(r"PUT /api/servers/one/files/content .*x")
    back()
    wait("apps")
    tap("apps")
    wait("Empty folder")
    back()
    wait("nginx.conf")
    back()


def apps():
    tab("Apps", "Shop API", exact=True)
    tap("Actions for Shop API")
    shot("app-menu")
    tap("Edit")
    wait("Edit Shop API")
    shot("app-form")
    scroll_tap("Save app")
    # An untouched variable goes back as null, which keeps the stored value.
    wait("Shop API")
    received(r'PUT /api/servers/one/apps/app1 .*"DATABASE_URL","value":null')
    tap("Deploy")
    wait("health: ok")
    wait("Deploy finished.")
    shot("deploy")
    back()
    back()


def databases():
    tab("Databases", "Shop database", exact=True)
    tap("Shop database")
    tap("customers")
    wait("ada@example.com")
    shot("table")
    tap("ada@example.com")
    wait("Row")
    tap("Close")
    back()
    tap("Query")
    fill(0, "delete from customers")
    hide_keyboard()
    tap("Run query")
    wait("Run this destructive statement?")
    tap("Run it")
    wait("2 rows affected", exact=False)
    received(r'"confirm":true')
    shot("query")
    back()
    back()
    back()


def system():
    tab("Docker", "shop-redis", exact=True)
    back()
    tab("Services", "nginx.service", exact=True)
    back()
    tab("Processes", "mysqld")
    back()
    tab("Cron", "/root/backup.sh")
    back()
    tab("Disk", "APT cache")
    back()
    tab("Nginx", "shop.example.com")
    tap("Test config")
    wait("test is successful", exact=False)
    back()
    tab("Ports", "443", exact=True)
    back()
    back()


def settings():
    tap("Activity")
    wait("Shop API on web-01", exact=False)
    shot("activity")
    tap("Settings")
    wait("Theme")
    shot("settings")
    tap("Dark")
    shot("settings-dark")
    scroll_to("Two-factor login")
    scroll_to("AI connections")
    shot("settings-ai")
    scroll_tap("Add connection")
    wait("Add AI connection")
    shot("ai-form")
    back()
    scroll_tap("Licenses")
    wait("Termux", exact=False)
    back()


def dark_screens():
    tap("Servers")
    tap("web-01")
    scroll_tap("Monitoring")
    wait("CPU")
    time.sleep(1)
    shot("monitoring-dark")
    back()
    back()


def launcher():
    """The icon as the phone draws it, in the app drawer."""
    shell("input keyevent 3")
    time.sleep(1)
    shell(f"input swipe {width // 2} {int(height * .8)} {width // 2} {int(height * .2)} 300")
    wait("Servup")
    shot("launcher")
    start()


def sign_out():
    tap("Settings")
    scroll_tap("Sign out")
    wait("Sign out?")
    tap("Sign out")
    wait("Sign in to Servup")
    received(r"POST /api/auth/logout")


width, height = map(int, re.findall(r"(\d+)x(\d+)", shell("wm size"))[-1])
for scale in ("window_animation_scale", "transition_animation_scale", "animator_duration_scale"):
    shell(f"settings put global {scale} 0")
shell("logcat -c -b all")
failed = False
try:
    for action in (network, login, stays_signed_in, server_home, monitoring, logs, copilot, terminal, files, apps, databases, system, settings, dark_screens, sign_out, launcher):
        step(action.__name__, action)
    with open(LOG) as file:
        missing = sorted({line for line in file.read().splitlines() if line.startswith("MISSING")})
    assert not missing, missing
    print("All steps passed.")
except (AssertionError, IndexError) as error:
    failed = True
    print(f"FAILED: {error}")
    shot("failure")
finally:
    with open(f"{OUT}/logcat.txt", "wb") as file:
        file.write(adb("logcat", "-d", check=False))
sys.exit(failed)
