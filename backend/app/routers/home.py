"""The home page's blocks for the site and the app (services/home.py)."""

from fastapi import APIRouter, Depends
from sqlalchemy.orm import Session

from app.db import get_db
from app.deps import get_current_user_optional
from app.models import User
from app.schemas.home import HomeBlockPublic, HomeOut
from app.services import home

router = APIRouter(tags=["catalog"])


@router.get("/home", response_model=HomeOut)
def home_blocks(
    user: User | None = Depends(get_current_user_optional), db: Session = Depends(get_db)
):
    """The blocks this viewer's home page shows today, in order; a null title or subtitle means
    the block's own words."""
    return HomeOut(
        blocks=[
            HomeBlockPublic(key=b.key, title=b.title, subtitle=b.subtitle)
            for b in home.visible(db, user)
        ]
    )
