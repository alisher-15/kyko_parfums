from fastapi import APIRouter, Depends, Query
from sqlalchemy.orm import Session

from app.db import get_db
from app.schemas.analytics import AnalyticsOut, SalesOut
from app.services import analytics

router = APIRouter(tags=["admin: analytics"])


@router.get("/analytics", response_model=AnalyticsOut)
def analytics_report(days: int = Query(default=30, ge=1, le=365), db: Session = Depends(get_db)):
    """«Аналитика»: what shoppers looked at, searched for and didn't find, for the last days."""
    return analytics.report(db, days)


@router.get("/analytics/sales", response_model=SalesOut)
def sales_report(days: int = Query(default=30, ge=1, le=3650), db: Session = Depends(get_db)):
    """«Продажи»: revenue, orders, the average check, the best sellers by revenue and margin, by
    brand, payment method and channel, for the last days (owner only, as all of «Аналитика»)."""
    return analytics.sales_report(db, days)
