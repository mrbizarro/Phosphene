"""Small local app icons. ImageIO decodes the thumbnail without launching an app."""
from __future__ import annotations

import base64
import ctypes as c
import functools
import plistlib
from pathlib import Path


@functools.lru_cache(maxsize=48)
def thumbnail(bundle: str) -> str:
    if not bundle:
        return ""
    try:
        root = Path(bundle) / "Contents"
        with (root / "Info.plist").open("rb") as stream:
            icon = plistlib.load(stream).get("CFBundleIconFile")
        if not icon or Path(icon).name != icon:
            return ""
        path = root / "Resources" / (icon if icon.endswith(".icns") else icon + ".icns")
        if path.is_symlink() or not path.is_file() or path.stat().st_size > 16 << 20:
            return ""
        return "data:image/png;base64," + base64.b64encode(_png(path.read_bytes())).decode("ascii")
    except Exception:
        return ""


def _png(raw):
    ptr, num = c.c_void_p, c.c_long
    cf = c.CDLL("/System/Library/Frameworks/CoreFoundation.framework/CoreFoundation")
    io = c.CDLL("/System/Library/Frameworks/ImageIO.framework/ImageIO")
    owned = []

    def call(lib, name, types, *args, result=ptr):
        fn = getattr(lib, name)
        fn.argtypes, fn.restype = types, result
        obj = fn(*args)
        if not obj:
            raise ValueError()
        if result is ptr:
            owned.append(obj)
        return obj

    try:
        data = call(cf, "CFDataCreate", [ptr, c.c_char_p, num], None, raw, len(raw))
        source = call(io, "CGImageSourceCreateWithData", [ptr, ptr], data, None)
        bound = c.c_int(48)
        size = call(cf, "CFNumberCreate", [ptr, num, ptr], None, 3, c.byref(bound))
        keys = (ptr * 2)(ptr.in_dll(io, "kCGImageSourceCreateThumbnailFromImageAlways"),
                         ptr.in_dll(io, "kCGImageSourceThumbnailMaxPixelSize"))
        values = (ptr * 2)(ptr.in_dll(cf, "kCFBooleanTrue"), size)
        opts = call(cf, "CFDictionaryCreate", [ptr, ptr, ptr, num, ptr, ptr],
                    None, keys, values, 2, None, None)
        image = call(io, "CGImageSourceCreateThumbnailAtIndex", [ptr, num, ptr], source, 0, opts)
        buf = call(cf, "CFDataCreateMutable", [ptr, num], None, 0)
        fmt = call(cf, "CFStringCreateWithCString", [ptr, c.c_char_p, c.c_uint32],
                   None, b"public.png", 0x08000100)
        dest = call(io, "CGImageDestinationCreateWithData", [ptr, ptr, num, ptr], buf, fmt, 1, None)
        io.CGImageDestinationAddImage.argtypes = [ptr, ptr, ptr]
        io.CGImageDestinationAddImage.restype = None
        io.CGImageDestinationAddImage(dest, image, None)
        call(io, "CGImageDestinationFinalize", [ptr], dest, result=c.c_bool)
        length = call(cf, "CFDataGetLength", [ptr], buf, result=num)
        cf.CFDataGetBytePtr.restype = ptr
        cf.CFDataGetBytePtr.argtypes = [ptr]
        return c.string_at(cf.CFDataGetBytePtr(buf), length)
    finally:
        cf.CFRelease.argtypes = [ptr]
        cf.CFRelease.restype = None
        for obj in reversed(owned):
            cf.CFRelease(obj)
