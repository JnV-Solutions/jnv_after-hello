#!/usr/bin/env python3
"""Generate After Hello icon assets (needs rsvg-convert). Output is committed,
so building the app never needs this script.  python3 tools/make-icons.py"""
import os, subprocess

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
GREEN, INK = '#34D399', '#09090B'

# The mark, in its design coordinates: JnV hexagon as a speech bubble, with a reply arrow.
HEX = '71,16 110.8,39 110.8,85 71,108 31.2,85 31.2,39'
TAIL = '40,88 26,114 56,98'
ARROW = 'M88 78 Q88 50 61 50 L51 50'
HEAD = 'M60 40 L50 50 L60 60'
CX, CY, R = 64.9, 72.5, 56.9          # smallest circle around the mark
S = 31 / R                            # fit inside the adaptive-icon safe zone (r=33 of 108)
TX, TY = 54 - S * CX, 54 - S * CY

def mark(arrow=INK):
    return (f'<g transform="translate({TX:.4f} {TY:.4f}) scale({S:.5f})">'
            f'<polygon points="{HEX}" fill="{GREEN}"/><polygon points="{TAIL}" fill="{GREEN}"/>'
            f'<path d="{ARROW}" fill="none" stroke="{arrow}" stroke-width="8" stroke-linecap="round"/>'
            f'<path d="{HEAD}" fill="none" stroke="{arrow}" stroke-width="8" stroke-linecap="round" stroke-linejoin="round"/></g>')

def svg(view, body):
    return f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="{view}">{body}</svg>'

def write(path, text):
    full = os.path.join(ROOT, path)
    os.makedirs(os.path.dirname(full), exist_ok=True)
    with open(full, 'w', newline='\n') as f:
        f.write(text)
    return full

def png(svg_text, out, size):
    full = os.path.join(ROOT, out)
    os.makedirs(os.path.dirname(full), exist_ok=True)
    subprocess.run(['rsvg-convert', '-w', str(size), '-h', str(size), '-o', full], input=svg_text.encode(), check=True)

fg = svg('0 0 108 108', mark())                                                     # adaptive foreground
square = svg('18 18 72 72', f'<rect x="18" y="18" width="72" height="72" rx="14" fill="{INK}"/>' + mark())
roundi = svg('18 18 72 72', f'<circle cx="54" cy="54" r="36" fill="{INK}"/>' + mark())
store = svg('18 18 72 72', f'<rect x="18" y="18" width="72" height="72" fill="{INK}"/>' + mark())
write('assets/icon/foreground.svg', fg)
write('assets/icon/icon.svg', square)

# Header logo for the app: the mark alone, cropped tight.
x0, y0 = TX + S * 26, TY + S * 16
w, h = S * (110.8 - 26), S * (114 - 16)
write('www/img/logo.svg', svg(f'{x0-0.5:.2f} {y0-0.5:.2f} {w+1:.2f} {h+1:.2f}', mark()))

# Legacy launcher PNGs (Android 7.x) and the PNG foreground Capacitor ships.
for dpi, k in {'mdpi': 1, 'hdpi': 1.5, 'xhdpi': 2, 'xxhdpi': 3, 'xxxhdpi': 4}.items():
    res = f'assets/android/res/mipmap-{dpi}'
    png(square, f'{res}/ic_launcher.png', int(48 * k))
    png(roundi, f'{res}/ic_launcher_round.png', int(48 * k))
    png(fg, f'{res}/ic_launcher_foreground.png', int(108 * k))

png(store, 'assets/store/play-icon-512.png', 512)

# Vector foreground for Android 8+ adaptive icons and the Android 12+ splash screen.
vector = f'''<?xml version="1.0" encoding="utf-8"?>
<vector xmlns:android="http://schemas.android.com/apk/res/android"
    android:width="108dp" android:height="108dp" android:viewportWidth="108" android:viewportHeight="108">
  <group android:translateX="{TX:.4f}" android:translateY="{TY:.4f}" android:scaleX="{S:.5f}" android:scaleY="{S:.5f}">
    <path android:fillColor="{GREEN}" android:pathData="M{HEX.replace(' ', ' L')} Z"/>
    <path android:fillColor="{GREEN}" android:pathData="M{TAIL.replace(' ', ' L')} Z"/>
    <path android:strokeColor="{INK}" android:strokeWidth="8" android:strokeLineCap="round" android:pathData="{ARROW}"/>
    <path android:strokeColor="{INK}" android:strokeWidth="8" android:strokeLineCap="round" android:strokeLineJoin="round" android:pathData="{HEAD}"/>
  </group>
</vector>
'''
write('assets/android/res/drawable/ic_launcher_fg.xml', vector)
adaptive = '''<?xml version="1.0" encoding="utf-8"?>
<adaptive-icon xmlns:android="http://schemas.android.com/apk/res/android">
  <background android:drawable="@color/ic_launcher_background"/>
  <foreground android:drawable="@drawable/ic_launcher_fg"/>
</adaptive-icon>
'''
write('assets/android/res/mipmap-anydpi-v26/ic_launcher.xml', adaptive)
write('assets/android/res/mipmap-anydpi-v26/ic_launcher_round.xml', adaptive)
write('assets/android/res/values/ic_launcher_background.xml',
      f'<?xml version="1.0" encoding="utf-8"?>\n<resources>\n  <color name="ic_launcher_background">{INK}</color>\n</resources>\n')
# Launch screen for Android 7-11: ink background with the mark in the middle.
write('assets/android/res/drawable/splash.xml', '''<?xml version="1.0" encoding="utf-8"?>
<layer-list xmlns:android="http://schemas.android.com/apk/res/android">
  <item android:drawable="@color/ic_launcher_background"/>
  <item android:gravity="center" android:width="160dp" android:height="160dp" android:drawable="@drawable/ic_launcher_fg"/>
</layer-list>
''')
print('icons written')
