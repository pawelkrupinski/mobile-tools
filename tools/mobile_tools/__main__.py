"""python3 -m mobile_tools <command>."""
import sys

from mobile_tools.cli import main

sys.exit(main(sys.argv[1:]))
