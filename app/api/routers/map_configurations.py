# SPDX-License-Identifier: Apache-2.0

"""Saved map configurations: list / save / rename / delete the `.mpky` files in the server's one folder.

Every route answers with the whole list, read from the folder after the change, so the browser never keeps a copy
that could disagree with the folder.
"""

from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel

from app.api.deps import get_config
from app.config import AppConfig
from app.core import mapconfigs

router = APIRouter(prefix="/api/map-configurations", tags=["map-configurations"])


class MapConfigurationItem(BaseModel):
    name: str
    saved_at: str
    payload: dict


class MapConfigurationList(BaseModel):
    folder: str                       # the folder on the server, as the server names it
    folder_windows: str | None = None  # the same folder as a Windows path, when the server can tell
    items: list[MapConfigurationItem]


class MapConfigurationSaveRequest(BaseModel):
    name: str
    payload: dict
    overwrite: bool = False


class MapConfigurationNameRequest(BaseModel):
    name: str


class MapConfigurationRenameRequest(BaseModel):
    name: str
    new_name: str


_STATUS = {"name_taken": 409, "not_found": 404, "folder_unavailable": 503}


def _refused(exc: mapconfigs.ConfigRefused) -> HTTPException:
    return HTTPException(status_code=_STATUS.get(exc.code, 422), detail={"code": exc.code, "message": exc.code})


def _list(cfg: AppConfig) -> MapConfigurationList:
    try:
        return MapConfigurationList(**mapconfigs.list_configs(cfg))
    except mapconfigs.ConfigRefused as exc:
        raise _refused(exc) from exc


@router.get("", response_model=MapConfigurationList)
def list_map_configurations(cfg: AppConfig = Depends(get_config)) -> MapConfigurationList:
    return _list(cfg)


@router.post("", response_model=MapConfigurationList)
def save_map_configuration(body: MapConfigurationSaveRequest, cfg: AppConfig = Depends(get_config)) -> MapConfigurationList:
    """Write one configuration file. An existing name is refused (409 name_taken) unless `overwrite` is set."""
    try:
        mapconfigs.save(cfg, body.name, body.payload, overwrite=body.overwrite)
    except mapconfigs.ConfigRefused as exc:
        raise _refused(exc) from exc
    return _list(cfg)


@router.post("/rename", response_model=MapConfigurationList)
def rename_map_configuration(body: MapConfigurationRenameRequest, cfg: AppConfig = Depends(get_config)) -> MapConfigurationList:
    try:
        mapconfigs.rename(cfg, body.name, body.new_name)
    except mapconfigs.ConfigRefused as exc:
        raise _refused(exc) from exc
    return _list(cfg)


@router.post("/delete", response_model=MapConfigurationList)
def delete_map_configuration(body: MapConfigurationNameRequest, cfg: AppConfig = Depends(get_config)) -> MapConfigurationList:
    """Deletes that one file from the folder. Lists, analyses and map settings in use are never touched."""
    try:
        mapconfigs.delete(cfg, body.name)
    except mapconfigs.ConfigRefused as exc:
        raise _refused(exc) from exc
    return _list(cfg)
