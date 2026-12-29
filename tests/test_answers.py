"""The answers that the TypeScript version is tested with are still what this code gives."""

from scripts.make_answers import FOLDER, answers


def test_a_repair_here_does_not_silently_part_from_the_typescript_version():
    for name, text in answers().items():
        assert (FOLDER / name).read_text() == text, (
            f"{name}: run `uv run python -m scripts.make_answers`"
        )
