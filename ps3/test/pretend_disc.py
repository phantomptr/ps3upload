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


def both(form, value):
    """Once in each order of its bytes, as discs have it. The PS3 reads the second one."""
    return struct.pack("<" + form, value) + struct.pack(">" + form, value)


def record(name, folder, at, size):
    name = name if folder else name + b";1"
    r = bytes(2) + both("I", at) + both("I", size) + bytes([126, 12, 27, 0, 0, 0, 0, 2 if folder else 0, 0, 0]) + both("H", 1) + bytes([len(name)]) + name
    r += bytes(len(r) % 2)
    return bytes([len(r)]) + r[1:]


def ps3_disc(title, id, icon, start=b"SCE\0"):
    """Complete enough for a real PS3: it loaded one and showed its files (2026-12-27)."""
    info = sfo(TITLE=title, TITLE_ID=id, CATEGORY="DG", VERSION="01.00")
    dots = [record(b"\0", True, 20, 2048), record(b"\1", True, 20, 2048)]
    end = icon.ljust(-(-len(icon) // 2048) * 2048, b"\0")
    sectors = 25 + len(end) // 2048
    # What is encrypted: nothing. Then whose disc it is.
    head = sector(struct.pack(">IIII", 1, 0, 0, sectors - 1)) + sector(b"PlayStation3".ljust(16, b"\0") + f"{id[:4]}-{id[4:]}".encode().ljust(32))
    folders = ((b"\0", 20, 1), (b"PS3_GAME", 21, 1), (b"USRDIR", 22, 2))
    paths = [b"".join(struct.pack(order + "BBIH", len(n), 0, at, above) + n + bytes(len(n) % 2) for n, at, above in folders) for order in "<>"]
    volume = (b"\1CD001\1\0" + b" " * 32 + b"PS3VOLUME".ljust(32) + bytes(8) + both("I", sectors) + bytes(32) + both("H", 1) * 2 + both("H", 2048)
              + both("I", len(paths[0])) + struct.pack("<II", 18, 0) + struct.pack(">II", 19, 0) + dots[0])
    volume = volume.ljust(881, b" ") + b"\1"
    return (head + bytes(14 * 2048) + sector(volume) + sector(b"\xffCD001\1") + sector(paths[0]) + sector(paths[1])
            + sector(*dots, record(b"PS3_GAME", True, 21, 2048))
            + sector(*dots, record(b"PARAM.SFO", False, 23, len(info)), record(b"ICON0.PNG", False, 25, len(icon)), record(b"USRDIR", True, 22, 2048))
            + sector(*dots, record(b"EBOOT.BIN", False, 24, 2048)) + sector(info) + sector(start) + end)
