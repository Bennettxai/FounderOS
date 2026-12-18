"""Read-only MIOSA guest check. Return one status, never commands, addresses or window data."""
import ctypes as c
import os
from pathlib import Path
import sys

# An unfamiliar image or process is not proof of inactivity. Linux comm is at most 15 bytes.
BASE = set("""
init systemd systemd-journal systemd-logind systemd-network systemd-resolve systemd-udevd
systemd-timesyn systemd-userdbd (sd-pam) dbus-daemon dbus-broker dbus-broker-lau
cron agetty polkitd rtkit-daemon sshd rsyslogd NetworkManager accounts-daemon
tini supervisord miosa-agent soma-agent miosa-guest-age spice-vdagent spice-vdagentd
Xorg Xvfb Xvnc Xtigervnc x11vnc xfce4-session xfce4-panel xfce4-power-man xfce4-notifyd
xfsettingsd xfdesktop xfwm4 xfconfd Thunar tumblerd lightdm lipanel openbox fluxbox
at-spi-bus-laun at-spi2-registr gvfsd gvfsd-fuse gvfsd-trash gvfs-udisks2-vo dconf-service
pulseaudio pipewire pipewire-pulse wireplumber gnome-keyring-d upowerd udisksd
""".split())


def classify(idle_ms, names, states):
    if idle_ms < int(sys.argv[1]) or any(state not in ("0A", "06") for state in states):
        return "busy"
    names = set(names)
    if not names.intersection({"Xorg", "Xvfb", "Xvnc", "Xtigervnc"}) or names - BASE:
        return "unknown"
    return "idle"


def desktop_idle():
    x = c.CDLL("libX11.so.6")
    ss = c.CDLL("libXss.so.1")
    x.XOpenDisplay.restype = c.c_void_p
    display = c.c_void_p(x.XOpenDisplay(None))
    if not display:
        return "unknown"
    x.XDefaultRootWindow.restype = c.c_ulong

    class Info(c.Structure):
        _fields_ = [("window", c.c_ulong), ("state", c.c_int), ("kind", c.c_int),
                    ("since", c.c_ulong), ("idle", c.c_ulong), ("mask", c.c_ulong)]

    info = Info()
    root = c.c_ulong(x.XDefaultRootWindow(display))
    if not ss.XScreenSaverQueryInfo(display, root, c.byref(info)):
        return "unknown"
    if "hidepid=" in Path("/proc/mounts").read_text():
        return "unknown"
    names = []
    for proc in Path("/proc").iterdir():
        if not proc.name.isdigit() or int(proc.name) == os.getpid():
            continue
        status = (proc / "status").read_text()
        if "Kthread:\t1\n" not in status:
            names.append((proc / "comm").read_text().strip())
    states = []
    for table in ("tcp", "tcp6"):
        path = Path("/proc/net") / table
        if table == "tcp6" and not path.exists():
            continue
        states.extend(row.split()[3] for row in path.read_text().splitlines()[1:])
    return classify(info.idle, names, states)


if __name__ == "__main__":
    try:
        print(desktop_idle())
    except (OSError, ValueError, IndexError, AttributeError):
        print("unknown")
