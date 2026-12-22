"""Generate the app icon set without external design assets."""
from pathlib import Path

from PIL import Image, ImageDraw

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / "src-tauri" / "icons"
SIZE = 1024


def rounded_mask(size: int, radius: int) -> Image.Image:
    mask = Image.new("L", (size, size), 0)
    ImageDraw.Draw(mask).rounded_rectangle((0, 0, size - 1, size - 1), radius=radius, fill=255)
    return mask


def make_icon() -> Image.Image:
    image = Image.new("RGBA", (SIZE, SIZE), (0, 0, 0, 0))
    bg = Image.new("RGBA", (SIZE, SIZE), (0, 0, 0, 0))
    draw = ImageDraw.Draw(bg)
    top = (21, 60, 51)
    bottom = (34, 101, 82)
    for y in range(SIZE):
        t = y / (SIZE - 1)
        color = tuple(int(top[i] * (1 - t) + bottom[i] * t) for i in range(3)) + (255,)
        draw.line((0, y, SIZE, y), fill=color)
    image.paste(bg, (0, 0), rounded_mask(SIZE, 220))

    draw = ImageDraw.Draw(image)
    draw.rounded_rectangle((42, 42, SIZE - 43, SIZE - 43), radius=188, outline=(102, 152, 128, 130), width=10)

    # Offset archival sheets.
    draw.rounded_rectangle((252, 216, 742, 770), radius=58, fill=(122, 158, 137, 255))
    draw.rounded_rectangle((274, 248, 762, 802), radius=58, fill=(207, 220, 204, 255))
    draw.rounded_rectangle((302, 282, 742, 808), radius=58, fill=(248, 243, 230, 255))
    draw.rounded_rectangle((302, 282, 360, 808), radius=30, fill=(222, 164, 77, 255))
    draw.rectangle((340, 290, 360, 800), fill=(222, 164, 77, 255))

    # Document lines and an archive box.
    ink = (31, 75, 62, 255)
    draw.rounded_rectangle((412, 382, 674, 410), radius=14, fill=ink)
    draw.rounded_rectangle((412, 448, 628, 474), radius=13, fill=(118, 143, 128, 255))
    draw.rounded_rectangle((412, 512, 598, 538), radius=13, fill=(118, 143, 128, 255))
    draw.rounded_rectangle((398, 604, 650, 700), radius=26, fill=ink)
    draw.rounded_rectangle((398, 604, 650, 634), radius=18, fill=(46, 112, 88, 255))
    draw.rounded_rectangle((500, 656, 548, 672), radius=8, fill=(248, 243, 230, 255))

    # Verified seal.
    draw.ellipse((574, 626, 786, 838), fill=(242, 185, 92, 255), outline=(248, 243, 230, 255), width=18)
    draw.line((628, 735, 682, 784, 746, 692), fill=(25, 70, 56, 255), width=28, joint="curve")
    return image


def main() -> None:
    OUT.mkdir(parents=True, exist_ok=True)
    icon = make_icon()
    icon.save(OUT / "icon.png")
    for px, name in ((32, "32x32.png"), (128, "128x128.png"), (256, "128x128@2x.png"), (512, "512x512.png")):
        icon.resize((px, px), Image.Resampling.LANCZOS).save(OUT / name)
    icon.save(OUT / "icon.ico", format="ICO", sizes=[(16, 16), (24, 24), (32, 32), (48, 48), (64, 64), (128, 128), (256, 256)])
    print(f"Generated icons in {OUT}")


if __name__ == "__main__":
    main()
