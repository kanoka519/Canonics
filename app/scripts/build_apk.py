#!/usr/bin/env python3
"""Portable Android APK build script for Canonics (API 36).

Usage:
  export ANDROID_HOME=/path/to/android-sdk
  export KEYSTORE_PATH=/path/to/your-release-key.jks
  export KEYSTORE_PASS=your_keystore_password
  export KEY_ALIAS=your_key_alias
  python3 app/scripts/build_apk.py
"""
import os
import shutil
import subprocess
import sys

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
BUILD_DIR = os.path.join(ROOT, "build")
DIST_DIR = os.path.join(ROOT, "dist")

SDK = os.environ.get("ANDROID_HOME") or os.environ.get("ANDROID_SDK_ROOT")
if not SDK:
    sys.exit("Error: Set ANDROID_HOME or ANDROID_SDK_ROOT to your Android SDK path.")

BUILD_TOOLS = os.environ.get("ANDROID_BUILD_TOOLS", os.path.join(SDK, "build-tools", "36.0.0"))
PLATFORM_JAR = os.environ.get("ANDROID_PLATFORM_JAR", os.path.join(SDK, "platforms", "android-36", "android.jar"))

AAPT2 = os.path.join(BUILD_TOOLS, "aapt2")
D8 = os.path.join(BUILD_TOOLS, "d8")
ZIPALIGN = os.path.join(BUILD_TOOLS, "zipalign")
APKSIGNER = os.path.join(BUILD_TOOLS, "apksigner")

def run(cmd):
    safe = ["<REDACTED>" if (i > 0 and cmd[i-1] in ("--ks-pass", "--key-pass")) else c for i, c in enumerate(cmd)]
    print("+", " ".join(safe))
    subprocess.check_call(cmd)

def main():
    os.makedirs(BUILD_DIR, exist_ok=True)
    os.makedirs(DIST_DIR, exist_ok=True)
    res_zip = os.path.join(BUILD_DIR, "res.zip")
    unaligned_apk = os.path.join(BUILD_DIR, "app-unaligned.apk")
    aligned_apk = os.path.join(BUILD_DIR, "app-aligned.apk")
    final_apk = os.path.join(DIST_DIR, "Canonics-release.apk")
    classes_dir = os.path.join(BUILD_DIR, "classes")
    dex_dir = os.path.join(BUILD_DIR, "dex")
    gen_dir = os.path.join(BUILD_DIR, "gen")
    for d in (classes_dir, dex_dir, gen_dir):
        shutil.rmtree(d, ignore_errors=True)
        os.makedirs(d, exist_ok=True)

    run([AAPT2, "compile", "--dir", os.path.join(ROOT, "res"), "-o", res_zip])
    run([
        AAPT2, "link", "-I", PLATFORM_JAR,
        "--manifest", os.path.join(ROOT, "AndroidManifest.xml"),
        "-A", os.path.join(ROOT, "assets"),
        "--java", gen_dir,
        "-o", unaligned_apk, res_zip,
    ])

    java_files = []
    for base in (os.path.join(ROOT, "src"), gen_dir):
        for r, _, files in os.walk(base):
            for fn in files:
                if fn.endswith(".java"):
                    java_files.append(os.path.join(r, fn))

    run(["javac", "-source", "11", "-target", "11", "-classpath", PLATFORM_JAR, "-d", classes_dir] + java_files)

    class_files = []
    for r, _, files in os.walk(classes_dir):
        for fn in files:
            if fn.endswith(".class"):
                class_files.append(os.path.join(r, fn))

    run([D8, "--lib", PLATFORM_JAR, "--min-api", "24", "--output", dex_dir] + class_files)
    run(["zip", "-j", unaligned_apk, os.path.join(dex_dir, "classes.dex")])
    run([ZIPALIGN, "-f", "-p", "4", unaligned_apk, aligned_apk])

    ks = os.environ.get("KEYSTORE_PATH")
    ks_pass = os.environ.get("KEYSTORE_PASS")
    key_alias = os.environ.get("KEY_ALIAS", "canonics")
    if ks and ks_pass:
        run([
            APKSIGNER, "sign",
            "--ks", ks, "--ks-key-alias", key_alias,
            "--ks-pass", "env:KEYSTORE_PASS",
            "--out", final_apk, aligned_apk,
        ])
        run([APKSIGNER, "verify", "--verbose", final_apk])
        print(f"Signed and verified APK created at: {final_apk}")
    else:
        unsigned_out = os.path.join(DIST_DIR, "Canonics-unsigned.apk")
        shutil.copy2(aligned_apk, unsigned_out)
        print(f"Unsigned aligned APK created at: {unsigned_out} (set KEYSTORE_PATH & KEYSTORE_PASS to sign)")

if __name__ == "__main__":
    main()
