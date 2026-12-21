# SPDX-License-Identifier: Apache-2.0

"""The "?" menu of the app: GET /api/help (About and Downloads), /api/help/guide/{page} (the bundled user guide)
and /api/help/legal/{name} (the license and notice files).

The user guide is read from docs/user-guide/ (the image copies it to /app/docs/user-guide): a page in the
requested language when that edition has it, else the English page. Only the guide pages (README and the
numbered chapters) and the four license/notice files can be read; every other name is a 404. These routes sit
behind the access key like every other route except /api/health.
"""
from __future__ import annotations

import re
from pathlib import Path

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel

from app import i18n
from app.api.deps import get_config, request_language
from app.config_help import resolved_downloads, resolved_install_scripts
from app.version import __version__, build_commit

router = APIRouter(prefix="/api/help", tags=["help"])

ROOT = Path(__file__).resolve().parents[3]
GUIDE_DIR = ROOT / "docs" / "user-guide"
APP_NAME = "LUC Analytics"
LICENSE_ID = "Apache-2.0"
_PAGE_RE = re.compile(r"^(README|\d\d-[a-z0-9-]+)$")
# name -> (file in the repository root / the image's /app, format)
LEGAL_FILES: dict[str, tuple[str, str]] = {
    "LICENSE": ("LICENSE", "text"),
    "NOTICE": ("NOTICE", "text"),
    "DATA-ATTRIBUTION": ("DATA-ATTRIBUTION.md", "markdown"),
    "THIRD-PARTY-NOTICES": ("THIRD-PARTY-NOTICES.md", "markdown"),
}


class DownloadLink(BaseModel):
    url: str | None = None
    checksum_url: str | None = None


class HelpInfo(BaseModel):
    app_name: str
    version: str
    build_commit: str
    beta: bool
    license: str
    contact_email: str
    legal: list[str]
    downloads: dict[str, DownloadLink]
    # the one-command install scripts per platform (windows, mac_linux); null = no direct link set
    install_scripts: dict[str, str | None]


class GuidePageRef(BaseModel):
    page: str
    title: str


class GuidePage(BaseModel):
    page: str
    lang: str
    fallback: bool
    markdown: str
    pages: list[GuidePageRef]


class LegalFile(BaseModel):
    name: str
    format: str
    content: str


def _is_beta(version: str) -> bool:
    return re.search(r"b\d+$", version) is not None


@router.get("", response_model=HelpInfo)
def help_info(cfg=Depends(get_config)):
    """The About facts, the Downloads links and the install-script links (each: the config value, else the built-in
    default, else null)."""
    return HelpInfo(
        app_name=APP_NAME,
        version=__version__,
        build_commit=build_commit(),
        beta=_is_beta(__version__),
        license=LICENSE_ID,
        contact_email=cfg.help.contact_email,
        legal=list(LEGAL_FILES),
        downloads={arch: DownloadLink(**links) for arch, links in resolved_downloads(cfg.help).items()},
        install_scripts=resolved_install_scripts(cfg.help),
    )


def guide_pages(guide_dir: Path | None = None) -> list[str]:
    """The readable page names (no .md): README first, then the numbered chapters in order."""
    guide_dir = guide_dir or GUIDE_DIR
    if not guide_dir.is_dir():
        return []
    names = sorted(p.stem for p in guide_dir.glob("*.md") if _PAGE_RE.match(p.stem))
    return sorted(names, key=lambda n: (n != "README", n))


def _page_file(page: str, lang: str, guide_dir: Path) -> tuple[Path, str]:
    """The file to serve and the language it is in: the edition of `lang` when it has the page, else English."""
    if lang != i18n.DEFAULT and lang in i18n.SUPPORTED:
        localized = guide_dir / lang / f"{page}.md"
        if localized.is_file():
            return localized, lang
    return guide_dir / f"{page}.md", i18n.DEFAULT


def _title(path: Path, fallback: str) -> str:
    for line in path.read_text(encoding="utf-8").splitlines():
        if line.startswith("# "):
            return line[2:].strip()
    return fallback


@router.get("/guide/{page}", response_model=GuidePage)
def guide_page(page: str, lang: str = Depends(request_language)):
    """One guide page as Markdown, in the request's language when that edition has it, and the page index."""
    pages = guide_pages()
    if page not in pages:
        raise HTTPException(404, "Not Found")
    path, served = _page_file(page, lang, GUIDE_DIR)
    index = [GuidePageRef(page=p, title=_title(_page_file(p, lang, GUIDE_DIR)[0], p)) for p in pages]
    return GuidePage(
        page=page,
        lang=served,
        fallback=served != lang,
        markdown=path.read_text(encoding="utf-8"),
        pages=index,
    )


@router.get("/legal/{name}", response_model=LegalFile)
def legal_file(name: str):
    """One of the license and notice files that ship with the app."""
    entry = LEGAL_FILES.get(name)
    if entry is None or not (ROOT / entry[0]).is_file():
        raise HTTPException(404, "Not Found")
    filename, fmt = entry
    return LegalFile(name=name, format=fmt, content=(ROOT / filename).read_text(encoding="utf-8"))
