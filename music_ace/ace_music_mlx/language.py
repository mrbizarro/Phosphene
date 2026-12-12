"""Use the Mac's system language identifier when a vocal plan omits its language."""
from ctypes import CDLL, Structure, c_bool, c_char_p, c_long, c_uint32, c_void_p, create_string_buffer
from functools import lru_cache


VOCAL_CODES = frozenset("""
    af ar az bg bn ca cs da de el en es fa fi fr he hi hr hu id is it ja kk ko
    la lt lv ms nb nl pa pl pt ro ru sk sr sv sw ta te th tl tr uk ur vi zh zu
""".split())


def vocal_code(tag):
    primary = tag.lower().split("-")[0]
    code = {"no": "nb", "fil": "tl"}.get(primary, primary)
    return code if code in VOCAL_CODES else "en"


class CFRange(Structure):
    _fields_ = [("location", c_long), ("length", c_long)]


@lru_cache(maxsize=1)
def foundation():
    lib = CDLL("/System/Library/Frameworks/CoreFoundation.framework/CoreFoundation")
    signatures = [
        ("CFStringCreateWithBytes", c_void_p, [c_void_p, c_char_p, c_long, c_uint32, c_bool]),
        ("CFStringGetLength", c_long, [c_void_p]),
        ("CFStringTokenizerCopyBestStringLanguage", c_void_p, [c_void_p, CFRange]),
        ("CFStringGetCString", c_bool, [c_void_p, c_char_p, c_long, c_uint32]),
        ("CFRelease", None, [c_void_p]),
    ]
    for name, result, args in signatures:
        function = getattr(lib, name)
        function.restype, function.argtypes = result, args
    return lib


def identify(lyrics):
    lib = foundation()
    utf8 = 0x08000100
    data = lyrics.encode("utf-8")
    text = lib.CFStringCreateWithBytes(None, data, len(data), utf8, False)
    if not text:
        raise ValueError("Cannot read lyric text")
    try:
        language = lib.CFStringTokenizerCopyBestStringLanguage(text, CFRange(0, lib.CFStringGetLength(text)))
        if language:
            try:
                code = create_string_buffer(64)
                if lib.CFStringGetCString(language, code, len(code), utf8):
                    return vocal_code(code.value.decode("ascii"))
            finally:
                lib.CFRelease(language)
    finally:
        lib.CFRelease(text)
    return "en"
