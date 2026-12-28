"""Starts the terminal client. The launchers (kairos, kairos.cmd) run this file by its full path, so what lies in the
folder the person stands in is never taken for a part of it. The app's own Python on Windows reads no PYTHONPATH, so the
place of the client is said here."""
import os
import sys

sys.path[:] = [os.path.dirname(os.path.abspath(__file__)), *(entry for entry in sys.path if os.path.isabs(entry))]

from kairos_cli.main import main  # noqa: E402

if __name__ == "__main__":
    sys.exit(main())
