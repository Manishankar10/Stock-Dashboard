"""Lazy HTML parsing helpers to avoid eager BeautifulSoup imports on server startup."""


def parse_html(markup, parser: str = "html.parser"):
    """Lazily import BeautifulSoup and return a parsed tree."""
    from bs4 import BeautifulSoup
    return BeautifulSoup(markup, parser)
