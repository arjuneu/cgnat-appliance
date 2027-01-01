from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel
from typing import Dict, Any, Optional
from auth import require_admin
import service_manager

router = APIRouter(prefix="/api/v1/services", tags=["Services"])


class UnitActionRequest(BaseModel):
    action: str


class VectorUpdateRequest(BaseModel):
    dry_run: bool = False
    sources: Optional[Dict[str, Any]] = None
    sinks: Optional[Dict[str, Any]] = None
    filters: Optional[Dict[str, Any]] = None


class VectorRollbackRequest(BaseModel):
    backup_name: str


class ClickHouseUpdateRequest(BaseModel):
    max_memory_usage_gb: Optional[float] = None
    max_execution_time: Optional[int] = None
    max_threads: Optional[int] = None
    max_concurrent_queries: Optional[int] = None
    background_pool_size: Optional[int] = None
    ttl_v4_days: Optional[int] = None
    ttl_v6_days: Optional[int] = None


class PartitionActionRequest(BaseModel):
    table: str
    partition: Optional[str] = None


class KillQueryRequest(BaseModel):
    query_id: str


@router.get("/status")
def list_services_status(user: Dict[str, Any] = Depends(require_admin)):
    return {"status": "ok", "units": service_manager.get_units_status()}


@router.post("/{unit}/action")
def run_unit_action(unit: str, req: UnitActionRequest, user: Dict[str, Any] = Depends(require_admin)):
    try:
        return service_manager.control_unit(unit, req.action)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


@router.get("/{unit}/logs")
def read_unit_logs(unit: str, lines: int = Query(100, ge=10, le=500), user: Dict[str, Any] = Depends(require_admin)):
    try:
        return {"status": "ok", "unit": unit, "logs": service_manager.get_unit_logs(unit, lines=lines)}
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


@router.get("/vector/config")
def get_vector_cfg(user: Dict[str, Any] = Depends(require_admin)):
    try:
        return {"status": "ok", "vector": service_manager.get_vector_config()}
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


@router.post("/vector/config")
def update_vector_cfg(req: VectorUpdateRequest, user: Dict[str, Any] = Depends(require_admin)):
    try:
        payload = req.model_dump(exclude_none=True)
        dry_run = payload.pop("dry_run", False)
        return service_manager.update_vector_config(payload, dry_run=dry_run)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


@router.get("/vector/backups")
def list_vector_baks(user: Dict[str, Any] = Depends(require_admin)):
    try:
        return {"status": "ok", "backups": service_manager.list_vector_backups()}
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


@router.post("/vector/rollback")
def rollback_vector(req: VectorRollbackRequest, user: Dict[str, Any] = Depends(require_admin)):
    try:
        return service_manager.rollback_vector_config(req.backup_name)
    except (ValueError, FileNotFoundError) as e:
        raise HTTPException(status_code=400, detail=str(e))
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


@router.get("/clickhouse/config")
def get_clickhouse_cfg(user: Dict[str, Any] = Depends(require_admin)):
    try:
        return {"status": "ok", "clickhouse": service_manager.get_clickhouse_status()}
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


@router.post("/clickhouse/config")
def update_clickhouse_cfg(req: ClickHouseUpdateRequest, user: Dict[str, Any] = Depends(require_admin)):
    try:
        return service_manager.update_clickhouse_config(req.model_dump(exclude_none=True))
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


@router.post("/clickhouse/rollback")
def rollback_ch_cfg(user: Dict[str, Any] = Depends(require_admin)):
    try:
        return service_manager.rollback_clickhouse_config()
    except FileNotFoundError as e:
        raise HTTPException(status_code=400, detail=str(e))
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


@router.get("/clickhouse/partitions")
def get_clickhouse_parts(table: str = Query("translations"), user: Dict[str, Any] = Depends(require_admin)):
    try:
        return {"status": "ok", "table": table, "partitions": service_manager.get_clickhouse_partitions(table)}
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


@router.post("/clickhouse/partitions/drop")
def drop_ch_partition(req: PartitionActionRequest, user: Dict[str, Any] = Depends(require_admin)):
    try:
        if not req.partition:
            raise ValueError("partition is required")
        return service_manager.drop_clickhouse_partition(req.table, req.partition)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


@router.post("/clickhouse/optimize")
def optimize_ch_table(req: PartitionActionRequest, user: Dict[str, Any] = Depends(require_admin)):
    try:
        return service_manager.optimize_clickhouse_table(req.table)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


@router.get("/clickhouse/queries")
def list_clickhouse_queries(user: Dict[str, Any] = Depends(require_admin)):
    try:
        return {"status": "ok", "queries": service_manager.get_clickhouse_queries()}
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


@router.post("/clickhouse/kill-query")
def kill_ch_query(req: KillQueryRequest, user: Dict[str, Any] = Depends(require_admin)):
    try:
        return service_manager.kill_clickhouse_query(req.query_id)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


@router.post("/vault/snapshot")
def create_vault_snap(user: Dict[str, Any] = Depends(require_admin)):
    try:
        return service_manager.snapshot_vault()
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


@router.post("/vault/rollback")
def rollback_vault_snap(user: Dict[str, Any] = Depends(require_admin)):
    try:
        return service_manager.rollback_vault()
    except FileNotFoundError as e:
        raise HTTPException(status_code=400, detail=str(e))
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))
