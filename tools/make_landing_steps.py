# Usage: python -I tools/make_landing_steps.py landing/img/steps
"""Install-step illustrations for the Mdluex IPTV site: one plain style for every device.
A thin dark TV / PC / phone, the real screen with its real words, and a red ring where the remote's focus goes."""
import os, re, sys

OUT = sys.argv[1]
os.makedirs(OUT, exist_ok=True)
RED = '#d11515'
INK = '#19191d'
F = "font-family='IBM Plex Sans, Segoe UI, Roboto, Arial, sans-serif'"


def t(x, y, s, size=12, w=500, fill='#f4f1ea', anchor='start', mono=False):
    fam = "font-family='IBM Plex Mono, Consolas, monospace'" if mono else ''
    s = s.replace('&', '&amp;').replace('<', '&lt;')
    return f"<text x='{x}' y='{y}' font-size='{size}' font-weight='{w}' fill='{fill}' text-anchor='{anchor}' {fam}>{s}</text>"


def r(x, y, w, h, fill, rx=4, extra=''):
    return f"<rect x='{x}' y='{y}' width='{w}' height='{h}' rx='{rx}' fill='{fill}' {extra}/>"


def focus(x, y, w, h, rx=6):
    return f"<rect x='{x - 3}' y='{y - 3}' width='{w + 6}' height='{h + 6}' rx='{rx + 2}' fill='none' stroke='{RED}' stroke-width='3'/>"


def toggle(x, y, on=True):
    bg = '#3f9b5e' if on else '#55555c'
    k = x + 20 if on else x + 4
    return r(x, y, 34, 18, bg, 9) + f"<circle cx='{k + 5}' cy='{y + 9}' r='7' fill='#fff'/>"


def mlogo(x, y, s):
    return (r(x, y, s, s, RED, s * 0.16) +
            f"<path d='M{x + s * .26} {y + s * .74} V{y + s * .3} L{x + s * .5} {y + s * .56} L{x + s * .74} {y + s * .3} V{y + s * .74}' "
            f"fill='none' stroke='#fff' stroke-width='{s * .1:.1f}' stroke-linejoin='round' stroke-linecap='round'/>")


def frame(inner, kind='tv', bg='#1b1b20'):
    """The device around a 380x214 screen."""
    head = f"<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 480 300' width='480' height='300' {F}>"
    floor = "<rect width='480' height='300' fill='#e9e5dc'/>"
    if kind == 'tv':
        dev = (r(40, 18, 400, 234, INK, 10) + f"<svg x='50' y='28' width='380' height='214' viewBox='0 0 380 214'>{r(0, 0, 380, 214, bg, 3)}{inner}</svg>"
               + "<path d='M170 252 L150 276 M310 252 L330 276' stroke='#19191d' stroke-width='6' stroke-linecap='round'/>")
    elif kind == 'pc':
        dev = (r(40, 14, 400, 236, INK, 10) + f"<svg x='50' y='24' width='380' height='214' viewBox='0 0 380 214'>{r(0, 0, 380, 214, bg, 3)}{inner}</svg>"
               + r(222, 250, 36, 22, INK, 0) + r(176, 270, 128, 10, INK, 5))
    else:  # phone, upright, with a TV behind it
        dev = (r(60, 30, 250, 150, '#cfc9bd', 8) + r(68, 38, 234, 134, '#bdb7aa', 4) +
               r(250, 40, 150, 250, INK, 22) + f"<svg x='262' y='60' width='126' height='214' viewBox='0 0 126 214'>{r(0, 0, 126, 214, bg, 6)}{inner}</svg>")
    return head + floor + dev + "</svg>"


def downloader_icon(x, y, s):
    return r(x, y, s, s, '#f08c00', s * .18) + f"<path d='M{x + s / 2} {y + s * .2} V{y + s * .62} M{x + s * .3} {y + s * .44} L{x + s / 2} {y + s * .64} L{x + s * .7} {y + s * .44} M{x + s * .26} {y + s * .8} H{x + s * .74}' stroke='#fff' stroke-width='{s * .09:.1f}' fill='none' stroke-linecap='round' stroke-linejoin='round'/>"


S = {}

# ---------------- Fire TV ----------------
S['firetv-1'] = frame(
    r(14, 14, 352, 28, '#2b3445', 14) + "<circle cx='34' cy='28' r='6' fill='none' stroke='#c9d2e0' stroke-width='2'/><path d='M38 32 l5 5' stroke='#c9d2e0' stroke-width='2'/>" +
    t(50, 33, 'Downloader', 13, 500) + downloader_icon(24, 62, 64) + t(104, 82, 'Downloader', 15, 600) + t(104, 100, 'AFTVnews', 11, 400, '#9aa6b8') +
    r(104, 114, 74, 28, '#f4f1ea', 6) + t(141, 133, 'Get', 13, 600, INK, 'middle') + focus(104, 114, 74, 28) +
    t(24, 190, 'Find → search “Downloader”', 11, 400, '#9aa6b8'), bg='#1e2633')
S['firetv-2'] = frame(
    t(20, 30, 'Settings › My Fire TV › Developer options', 11, 500, '#9aa6b8') + t(20, 58, 'Install unknown apps', 17, 600) +
    r(20, 76, 340, 34, '#2b3445', 6) + t(34, 98, 'Downloader', 13, 500) + toggle(312, 84, True) + focus(20, 76, 340, 34) +
    r(20, 116, 340, 34, '#232c3a', 6) + t(34, 138, 'Silk Browser', 13, 400, '#9aa6b8') + toggle(312, 124, False) +
    t(20, 186, 'No “Developer options”? Settings › My Fire TV › About,', 10, 400, '#9aa6b8') + t(20, 200, 'then click your device name 7 times.', 10, 400, '#9aa6b8'), bg='#1e2633')
S['tv-code'] = frame(
    downloader_icon(20, 18, 30) + t(60, 39, 'Downloader', 14, 600) + t(20, 82, 'Enter a URL or Search Term', 12, 400, '#9aa6b8') +
    r(20, 92, 250, 44, '#f4f1ea', 6) + t(36, 122, '2805086', 24, 600, INK, mono=True) + focus(20, 92, 250, 44) +
    r(282, 92, 78, 44, '#f08c00', 6) + t(321, 119, 'Go', 15, 600, '#fff', 'middle') +
    t(20, 176, 'Type it with the remote and press Go.', 11, 400, '#9aa6b8'), bg='#252629')
S['tv-install'] = frame(
    r(70, 30, 240, 154, '#2a2a30', 10) + mlogo(170, 46, 40) + t(190, 108, 'Mdluex IPTV', 15, 600, '#f4f1ea', 'middle') +
    t(190, 126, 'Do you want to install this app?', 10, 400, '#9aa6b8', 'middle') +
    r(92, 140, 90, 30, '#3a3a42', 6) + t(137, 160, 'Cancel', 12, 500, '#c9c4ba', 'middle') +
    r(198, 140, 90, 30, '#f4f1ea', 6) + t(243, 160, 'Install', 12, 600, INK, 'middle') + focus(198, 140, 90, 30), bg='#141417')

# ---------------- Android TV ----------------
S['android-1'] = frame(
    t(20, 30, 'Google Play', 13, 600, '#c9c4ba') + r(20, 44, 340, 26, '#2a2d33', 13) + t(36, 61, 'Downloader', 12, 500) +
    downloader_icon(20, 86, 60) + t(96, 106, 'Downloader by AFTVnews', 14, 600) + t(96, 124, 'Tools', 11, 400, '#9aa6b8') +
    r(96, 136, 92, 28, '#2e7d55', 6) + t(142, 155, 'Install', 12, 600, '#fff', 'middle') + focus(96, 136, 92, 28), bg='#1c1d20')
S['android-2'] = frame(
    t(20, 30, 'Settings › Apps › Security & restrictions', 11, 500, '#9aa6b8') + t(20, 58, 'Unknown sources', 17, 600) +
    r(20, 76, 340, 34, '#2a2d33', 6) + t(34, 98, 'Downloader', 13, 500) + toggle(312, 84, True) + focus(20, 76, 340, 34) +
    r(20, 116, 340, 34, '#232529', 6) + t(34, 138, 'Files', 13, 400, '#9aa6b8') + toggle(312, 124, False) +
    t(20, 186, 'Names differ by brand: look for “Install unknown apps”.', 10, 400, '#9aa6b8'), bg='#1c1d20')

# ---------------- Samsung ----------------
keys = ''.join(r(78 + i * 46, 96, 38, 38, '#f4f1ea', 8) + t(97 + i * 46, 122, str(i + 1), 18, 700, INK, 'middle') for i in range(5))
S['samsung-1'] = frame(
    t(20, 30, 'Apps', 17, 600) + ''.join(r(20 + i * 70, 44, 60, 36, '#2a2b35', 6) for i in range(5)) + keys + focus(78, 96, 222, 38, 8) +
    t(190, 168, 'In Apps, press 1 2 3 4 5 on the remote', 12, 500, '#c9c4ba', 'middle'), bg='#15161c')
S['samsung-2'] = frame(
    r(60, 22, 260, 172, '#24252e', 10) + t(190, 50, 'Developer mode', 15, 600, '#f4f1ea', 'middle') +
    t(84, 82, 'Developer mode', 12, 500) + toggle(262, 70, True) + focus(254, 68, 50, 22, 11) +
    t(84, 112, 'Host PC IP', 12, 500) + r(84, 120, 212, 26, '#f4f1ea', 4) + t(94, 138, '192.168.1.20', 13, 600, INK, mono=True) +
    r(150, 156, 80, 26, '#3a3b46', 6) + t(190, 174, 'OK', 12, 600, '#f4f1ea', 'middle'), bg='#15161c')
rows = ''.join(r(8, 40 + i * 38, 110, 32, '#2a2b35', 6) + r(14, 47 + i * 38, 18, 18, '#3c3d4a', 4) + r(38, 53 + i * 38, 44 + (i % 2) * 12, 7, '#4a4b58', 3) for i in (0, 2, 3))
S['samsung-3'] = frame(
    t(63, 26, 'Apps2Samsung', 11, 600, '#f4f1ea', 'middle') + rows +
    r(8, 80, 110, 34, '#33343f', 6) + mlogo(13, 88, 18) + t(36, 93, 'Mdluex IPTV', 8, 600) +
    r(36, 97, 40, 13, '#1f6feb', 4) + t(56, 106.5, 'Install', 7, 700, '#fff', 'middle') + focus(36, 97, 40, 13, 4) +
    t(63, 196, 'Phone or PC, same Wi-Fi', 7, 400, '#9aa6b8', 'middle'), kind='phone', bg='#15161c')

# ---------------- LG ----------------
S['lg-1'] = frame(
    t(20, 32, 'Developer Mode', 17, 600) + t(20, 50, 'Sign in with your LG account first', 10, 400, '#a8a0a6') +
    r(20, 64, 340, 32, '#2b2329', 6) + t(34, 85, 'Dev Mode Status', 12, 500) + toggle(312, 71, True) + focus(20, 64, 340, 32) +
    r(20, 102, 340, 32, '#2b2329', 6) + t(34, 123, 'Key Server', 12, 500) + toggle(312, 109, True) +
    r(20, 140, 340, 32, '#2b2329', 6) + t(34, 161, 'Remain session', 12, 500) + t(346, 161, '999:59', 12, 600, '#f4f1ea', 'end', True), bg='#1d171b')
S['lg-2'] = frame(
    r(0, 0, 380, 22, '#2c2f36', 0) + t(12, 15, 'webOS Dev Manager', 10, 600, '#c9c4ba') +
    r(12, 34, 160, 40, '#2a2d34', 6) + t(24, 52, 'My LG TV', 12, 600) + t(24, 66, '192.168.1.25 · connected', 9, 400, '#7fd3a0') +
    r(186, 34, 182, 140, '#24262c', 6) + t(198, 54, 'Homebrew Channel', 12, 600) + t(198, 70, 'Lets you install apps', 9, 400, '#9aa6b8') +
    t(198, 82, 'from community lists.', 9, 400, '#9aa6b8') + r(198, 132, 100, 28, '#f4f1ea', 6) + t(248, 150, 'Install', 12, 600, INK, 'middle') + focus(198, 132, 100, 28),
    kind='pc', bg='#1a1c20')
S['lg-3'] = frame(
    t(20, 32, 'Homebrew Channel › Settings', 13, 600, '#c9c4ba') +
    r(20, 50, 340, 32, '#2b2329', 6) + t(34, 71, 'Block system updates', 12, 500) + toggle(312, 57, False) +
    r(20, 90, 340, 32, '#2b2329', 6) + t(34, 111, 'webosbrew.org Non-free software', 12, 500) + toggle(312, 97, True) + focus(20, 90, 340, 32) +
    r(20, 130, 340, 32, '#2b2329', 6) + t(34, 151, 'Extra repositories', 12, 500) + t(346, 151, '›', 14, 600, '#a8a0a6', 'end') +
    t(20, 190, 'Mdluex IPTV is in this list.', 10, 400, '#9aa6b8'), bg='#1d171b')
S['lg-4'] = frame(
    t(20, 32, 'Homebrew Channel', 15, 600) + ''.join(r(20 + i * 88, 50, 78, 78, '#2b2329', 8) for i in range(4)) +
    mlogo(39, 62, 40) + t(59, 120, 'Mdluex IPTV', 9, 600, '#f4f1ea', 'middle') + focus(20, 50, 78, 78, 8) +
    r(20, 146, 110, 30, '#f4f1ea', 6) + t(75, 166, 'Install', 13, 600, INK, 'middle'), bg='#1d171b')

# ---------------- Windows PC ----------------
S['win-1'] = frame(
    r(0, 0, 380, 22, '#e3e1dc', 0) + r(60, 5, 200, 12, '#fff', 6) + t(66, 15, 'iptv.mdluex.com', 8, 500, '#555') + r(0, 22, 380, 192, '#f6f4ef', 0) +
    t(28, 64, 'Install on Windows PC', 16, 700, INK) + r(28, 80, 150, 32, RED, 6) + t(103, 101, 'Download for Windows', 10, 600, '#fff', 'middle') +
    r(214, 28, 158, 50, '#fff', 6, "stroke='#d9d4c9'") + t(226, 48, 'MdluexIPTV-…-windows.zip', 9, 600, INK) + t(226, 64, '40 MB · done', 9, 400, '#3f9b5e') +
    focus(28, 80, 150, 32), kind='pc', bg='#f6f4ef')
S['win-2'] = frame(
    r(0, 0, 380, 22, '#e3e1dc', 0) + t(10, 15, 'Downloads', 9, 600, '#333') + r(0, 22, 380, 192, '#fbfaf7', 0) +
    "<path d='M40 60 h26 l8 8 h40 a4 4 0 0 1 4 4 v46 a4 4 0 0 1 -4 4 h-74 a4 4 0 0 1 -4 -4 v-54 a4 4 0 0 1 4 -4z' fill='#f2c14e'/>" +
    "<path d='M70 70 v48' stroke='#8a6d1f' stroke-width='3' stroke-dasharray='4 3'/>" + t(36, 142, 'MdluexIPTV-…-windows.zip', 9, 500, '#333') +
    r(170, 54, 170, 112, '#fff', 6, "stroke='#d9d4c9'") + r(176, 62, 158, 22, '#fde7e7', 4) + t(186, 77, 'Extract All…', 11, 600, '#9b1010') +
    focus(176, 62, 158, 22, 4) + r(186, 96, 110, 7, '#d4d7dd', 3) + r(186, 114, 90, 7, '#d4d7dd', 3) + r(186, 132, 120, 7, '#d4d7dd', 3) +
    t(36, 184, 'Right-click the file', 10, 500, '#555'), kind='pc', bg='#fbfaf7')
S['win-3'] = frame(
    t(22, 44, 'Windows protected your PC', 15, 700, '#fff') + r(22, 56, 260, 6, '#ffffff', 3, "opacity='.55'") + r(22, 70, 200, 6, '#ffffff', 3, "opacity='.55'") +
    t(22, 100, 'More info', 11, 600, '#fff') + "<path d='M22 104 h54' stroke='#fff' stroke-width='1'/>" +
    r(196, 168, 82, 28, '#fff', 3) + t(237, 186, 'Run anyway', 11, 700, '#1f5f9e', 'middle') + focus(196, 168, 82, 28, 3) +
    r(288, 168, 76, 28, '#dfe6ee', 3) + t(326, 186, 'Don’t run', 11, 500, '#333', 'middle') +
    t(22, 140, 'Only the first time: the app is new, not unsafe.', 10, 400, '#d7e6f5'), kind='pc', bg='#1f5f9e')
S['tv-playlist'] = frame(
    r(60, 16, 260, 182, '#1e1e24', 10) + t(80, 42, 'Add IPTV playlist', 14, 700) +
    ''.join(t(80, 62 + i * 38, lab, 9, 500, '#9aa6b8') + r(80, 67 + i * 38, 220, 20, '#2e2e36', 4) for i, lab in enumerate(['Server address', 'Username', 'Password'])) +
    t(88, 81, 'http://your-provider:8080', 9, 500, '#f4f1ea', mono=True) + focus(80, 67, 220, 20, 4) +
    r(80, 170, 70, 20, RED, 5) + t(115, 184, 'Save', 10, 700, '#fff', 'middle'), bg='#0f0f12')

for name, svg in S.items():
    open(os.path.join(OUT, name + '.svg'), 'w', encoding='utf-8').write(svg)
print(len(S), 'illustrations')
