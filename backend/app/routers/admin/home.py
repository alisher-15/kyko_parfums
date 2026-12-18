"""«Главная страница»: the owner arranges the home page's blocks (services/home.py)."""

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.orm import Session

from app.db import get_db
from app.schemas.home import HomeBlockAdmin, HomeBlocksIn
from app.services import home

router = APIRouter(prefix="/home-blocks")


def _out(db: Session) -> list[HomeBlockAdmin]:
    return [
        HomeBlockAdmin(
            key=b.key,
            position=position,
            hidden=b.hidden,
            title=b.title,
            subtitle=b.subtitle,
            starts_on=b.starts_on,
            ends_on=b.ends_on,
            audience=b.audience,
            default_title=b.definition.default_title,
            default_subtitle=b.definition.default_subtitle,
            titled=b.definition.titled,
        )
        for position, b in enumerate(home.load(db))
    ]


@router.get("", response_model=list[HomeBlockAdmin])
def list_blocks(db: Session = Depends(get_db)):
    return _out(db)


@router.put("", response_model=list[HomeBlockAdmin])
def save_blocks(data: HomeBlocksIn, db: Session = Depends(get_db)):
    """The whole list in its new order: a block left out would have no place."""
    keys = [b.key for b in data.blocks]
    unknown = [k for k in keys if k not in home.BY_KEY]
    if unknown:
        raise HTTPException(422, f"Неизвестный блок: {', '.join(unknown)}")
    if len(set(keys)) != len(keys):
        raise HTTPException(422, "Блок указан дважды")
    if set(keys) != set(home.BY_KEY):
        raise HTTPException(
            422,
            "Нужны все блоки главной; обновите страницу и попробуйте снова",
        )
    home.save(
        db,
        [
            home.Block(
                definition=home.BY_KEY[b.key],
                hidden=b.hidden,
                title=b.title,
                subtitle=b.subtitle,
                starts_on=b.starts_on,
                ends_on=b.ends_on,
                audience=b.audience,
            )
            for b in data.blocks
        ],
    )
    return _out(db)


@router.post("/reset", response_model=list[HomeBlockAdmin])
def reset_blocks(db: Session = Depends(get_db)):
    home.reset(db)
    return _out(db)
