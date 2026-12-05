"""Framework-agnostic service errors, mapped to HTTP responses in app.main.

Services raise these instead of fastapi.HTTPException so they stay usable from
jobs, scripts, and tests. Any other exception surfaces as a 500.
"""

from __future__ import annotations


class ServiceError(Exception):
    status_code = 500


class BadRequest(ServiceError):
    status_code = 400


class NotFound(ServiceError):
    status_code = 404


class Conflict(ServiceError):
    status_code = 409
