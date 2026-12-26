"""A small disc image of a PS3 game that does not exist, for tests and pictures."""
import struct


def sfo(**values):
    rows = keys = data = b""
    for key, value in sorted(values.items()):
        text = value.encode() + b"\0"
        rows += struct.pack("<HBBIII", len(keys), 4, 2, len(text), len(text), len(data))
        keys += key.encode() + b"\0"
        data += text
    at = 20 + len(rows)
    return b"\0PSF\1\1\0\0" + struct.pack("<III", at, at + len(keys), len(values)) + rows + keys + data


def sector(*parts):
    return b"".join(parts).ljust(2048, b"\0")


def record(name, folder, at, size):
    name = name if folder else name + b";1"
    r = bytes(2) + struct.pack("<IIII", at, 0, size, 0) + bytes(7) + bytes([2 if folder else 0]) + bytes(6) + bytes([len(name)]) + name
    r += bytes(len(r) % 2)
    return bytes([len(r)]) + r[1:]


def ps3_disc(title, id, icon, start=b"SCE\0"):
    info = sfo(TITLE=title, TITLE_ID=id, CATEGORY="DG", VERSION="01.00")
    dots = [record(b"\0", True, 20, 2048), record(b"\1", True, 20, 2048)]
    return (bytes(16 * 2048) + sector(b"\1CD001".ljust(156, b"\0"), dots[0]) + bytes(3 * 2048)
            + sector(*dots, record(b"PS3_GAME", True, 21, 2048))
            + sector(*dots, record(b"PARAM.SFO", False, 23, len(info)), record(b"ICON0.PNG", False, 25, len(icon)), record(b"USRDIR", True, 22, 2048))
            + sector(*dots, record(b"EBOOT.BIN", False, 24, 2048)) + sector(info) + sector(start) + icon.ljust(-(-len(icon) // 2048) * 2048, b"\0"))
