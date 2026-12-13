"""The iPhone app's motion springs as CSS linear() curves (iOS design audit, 2026-11-16).

kairos-ios Design/Palette.swift defines the app's motion as SwiftUI springs:
    Motion.snappy  .spring(response: 0.32, dampingFraction: 0.82)
    Motion.bouncy  .spring(response: 0.46, dampingFraction: 0.72)
    Motion.sheet   .spring(response: 0.50, dampingFraction: 0.86)
CSS has no spring, but linear() can trace one point by point. This prints the curves and the
duration each needs (--rd-dur-spring-*, until the spring stays within 0.2% of rest), for
static/css/redesign-motion.css. scripts/test_spring_curves.py checks the stylesheet still
matches, so the numbers have one source.

Run: python scripts/spring_curves.py
"""
import math

SPRINGS = {"snappy": (0.32, 0.82), "bouncy": (0.46, 0.72), "sheet": (0.50, 0.86)}
SAMPLES = 28      # points along the curve; the last one is 1 exactly
SETTLE = 0.002    # the curve ends once the spring stays this close to rest


def position(response: float, damping: float, t: float) -> float:
    """An underdamped spring from 0 to 1 (SwiftUI's response/dampingFraction model)."""
    w0 = 2 * math.pi / response
    wd = w0 * math.sqrt(1 - damping * damping)
    return 1 - math.exp(-damping * w0 * t) * (math.cos(wd * t) + damping * w0 / wd * math.sin(wd * t))


def settle_time(response: float, damping: float) -> float:
    last, t = 0.0, 0.0
    while t < 3:
        if abs(1 - position(response, damping, t)) > SETTLE:
            last = t
        t += 0.0005
    return last


def number(value: float) -> str:
    text = f"{value:.4f}".rstrip("0").rstrip(".")
    return text if text not in ("", "-0") else "0"


def curve(name: str) -> tuple[str, int]:
    response, damping = SPRINGS[name]
    end = settle_time(response, damping)
    points = [number(position(response, damping, end * i / SAMPLES)) for i in range(SAMPLES)] + ["1"]
    points[0] = "0"
    return f"linear({','.join(points)})", round(end * 1000 / 10) * 10


def css() -> str:
    lines = []
    for name in SPRINGS:
        value, ms = curve(name)
        lines.append(f"  --rd-spring-{name}: {value};")
        lines.append(f"  --rd-dur-spring-{name}: {ms}ms;")
    return "\n".join(lines)


if __name__ == "__main__":
    print(css())
