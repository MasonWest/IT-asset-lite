"""「把资产挂到点位」的边界 —— 尤其是 `only_unbound` 那道闸。

## 为什么要单独钉这个

`POST /api/workstations/{id}/assets` 原本是「任意资产挪到这个点位」，
语义没错但**在地图那个入口上是危险的**：侧栏「挂入已有设备」给用户看的是
打开弹窗那一刻的无点位快照，用户挑完点确定期间，如果另一台设备已经被别人挂到了
W12，原实现会**静默把它从 W12 抢过来** —— 没有提示，只有一个事后才翻得到的履历。

`only_unbound=true` 把这种情况挡成 409，并且**整体失败、一台都不写**：
跳过冲突那几台会得到"我选了 3 台，怎么只挂了 2 台"的静默损失。

## 库怎么隔离

沿用 `test_floor_maps.py` 的做法：import `app.*` 之前先把 `IT_ASSET_DATA_DIR`
指到 `.tmp/`（一个 discover 进程只能有一个 `DB_FILE`），测试自己用**内存库**
+ `dependency_overrides[get_db]` —— 不碰那个文件库，也不给别的用例留脏数据。
"""

from __future__ import annotations

import os
import unittest
from pathlib import Path

# --- 必须在 import app.* 之前 ------------------------------------------------ #
_BACKEND = Path(__file__).resolve().parent.parent
_TMP_DIR = (_BACKEND.parent / ".tmp" / "light_tests_db").resolve()
_TMP_DIR.mkdir(parents=True, exist_ok=True)
os.environ["IT_ASSET_DATA_DIR"] = str(_TMP_DIR)

from fastapi.testclient import TestClient  # noqa: E402
from sqlalchemy import create_engine, select  # noqa: E402
from sqlalchemy.orm import Session  # noqa: E402
from sqlalchemy.pool import StaticPool  # noqa: E402

from app import models  # noqa: E402,F401  让 metadata 里凑齐所有表
from app.database import Base, DB_FILE, get_db  # noqa: E402
from app.main import app  # noqa: E402
from app.models import Asset, AssetEvent, AssetStatus, AuditLog, DeviceType, Workstation  # noqa: E402

if not str(DB_FILE).startswith(str(_TMP_DIR)):  # pragma: no cover
    raise RuntimeError(f"拒绝在非临时库上运行挂资产测试：DB_FILE={DB_FILE}")

_engine = create_engine(
    "sqlite://",
    connect_args={"check_same_thread": False},
    poolclass=StaticPool,
)


def _override_get_db():
    with Session(_engine) as session:
        yield session


class StationBindTestBase(unittest.TestCase):
    """每个用例一张全新的内存库：两个点位 + 一台无点位设备 + 一台在 W1 的设备。"""

    def setUp(self) -> None:
        Base.metadata.create_all(_engine)
        app.dependency_overrides[get_db] = _override_get_db
        self.client = TestClient(app)

        with Session(_engine) as db:
            dt = DeviceType(name="笔记本", sort_order=1)
            db.add(dt)
            db.flush()
            w1 = Workstation(code="W1", x=0, y=0, user_name="员工A")
            w2 = Workstation(code="W2", x=80, y=0, user_name="员工B")
            db.add_all([w1, w2])
            db.flush()
            db.add_all(
                [
                    Asset(asset_code="A100-01-00001", device_type_id=dt.id, status=AssetStatus.IDLE),
                    Asset(
                        asset_code="A100-01-00002",
                        device_type_id=dt.id,
                        status=AssetStatus.IN_USE,
                        user_name="员工A",
                        workstation_id=w1.id,
                    ),
                ]
            )
            db.commit()
            self.free_id = db.execute(
                select(Asset.id).where(Asset.asset_code == "A100-01-00001")
            ).scalar_one()
            self.taken_id = db.execute(
                select(Asset.id).where(Asset.asset_code == "A100-01-00002")
            ).scalar_one()
            self.w1_id, self.w2_id = w1.id, w2.id

    def tearDown(self) -> None:
        app.dependency_overrides.clear()
        Base.metadata.drop_all(_engine)

    def bind(self, station_id: int, asset_ids: list[int], **extra):
        return self.client.post(
            f"/api/workstations/{station_id}/assets",
            json={"asset_ids": asset_ids, "operator": "测试", **extra},
        )

    def station_of(self, asset_id: int):
        with Session(_engine) as db:
            return db.get(Asset, asset_id).workstation_id

    def counts(self) -> tuple[int, int]:
        with Session(_engine) as db:
            events = len(db.execute(select(AssetEvent)).scalars().all())
            audits = len(db.execute(select(AuditLog)).scalars().all())
        return events, audits


class TestBindUnboundAsset(StationBindTestBase):
    """正常路径：无点位设备挂上去 = 改一个字段 + 1 条履历 + 1 条审计。"""

    def test_moves_and_records(self):
        res = self.bind(self.w2_id, [self.free_id], only_unbound=True)
        self.assertEqual(res.status_code, 200, res.text)
        self.assertEqual(res.json()["moved"], 1)
        self.assertEqual(res.json()["asset_codes"], ["A100-01-00001"])
        self.assertEqual(self.station_of(self.free_id), self.w2_id)

        events, audits = self.counts()
        self.assertEqual(events, 1, "每台设备各 1 条履历")
        self.assertEqual(audits, 1, "一次操作 = 1 条审计，不是每台一条")

    def test_already_on_target_is_noop_not_error(self):
        # 挂到它已经在的点位 = 什么都不写，但也不算失败
        self.bind(self.w1_id, [self.taken_id], only_unbound=True)
        events, audits = self.counts()
        self.assertEqual((events, audits), (0, 0))
        self.assertEqual(self.station_of(self.taken_id), self.w1_id)


class TestOnlyUnboundGuard(StationBindTestBase):
    """开了闸之后，已经有点位的设备必须整体 409，且**一台都不写**。"""

    def test_rejects_taken_asset(self):
        res = self.bind(self.w2_id, [self.taken_id], only_unbound=True)
        self.assertEqual(res.status_code, 409, res.text)
        detail = res.json()["detail"]
        self.assertIn("A100-01-00002", detail)
        self.assertIn("W1", detail, "要说出它现在在哪个点位，用户才知道去哪找")
        self.assertIn("换点位", detail, "要给出正确出路，不能只说'不行'")

        self.assertEqual(self.station_of(self.taken_id), self.w1_id, "被拒时不能改数据")
        self.assertEqual(self.counts(), (0, 0), "被拒时不能留履历 / 审计")

    def test_rejects_whole_batch(self):
        """混着选的场景：3 台里 1 台已被占 → 整体失败，另外 2 台也不能偷偷挂上。

        只跳过冲突那台会变成"我选了 3 台，怎么只挂了 2 台"的静默损失。
        """
        with Session(_engine) as db:
            dt_id = db.execute(select(DeviceType.id)).scalar_one()
            extra = [
                Asset(asset_code=f"A100-01-0000{i}", device_type_id=dt_id, status=AssetStatus.IDLE)
                for i in (3, 4)
            ]
            db.add_all(extra)
            db.commit()
            extra_ids = [a.id for a in extra]

        res = self.bind(self.w2_id, [self.free_id, self.taken_id, *extra_ids], only_unbound=True)
        self.assertEqual(res.status_code, 409, res.text)
        for aid in [self.free_id, *extra_ids]:
            self.assertIsNone(self.station_of(aid), "整体失败 = 一台都不许动")
        self.assertEqual(self.counts(), (0, 0))

    def test_flag_off_keeps_old_behaviour(self):
        """不传 `only_unbound` 的调用方（脚本 / 迁移）行为不变 —— 这是向后兼容的根据。"""
        res = self.bind(self.w2_id, [self.taken_id])
        self.assertEqual(res.status_code, 200, res.text)
        self.assertEqual(self.station_of(self.taken_id), self.w2_id)


if __name__ == "__main__":
    unittest.main()
