import argparse

from .train import main

if __name__ == "__main__":
    parser = argparse.ArgumentParser(prog="ml")
    parser.add_argument("--version", type=int, default=1)
    main(parser.parse_args().version)
