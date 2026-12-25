from datetime import datetime, timedelta, timezone
import math
import uuid

from fastapi import APIRouter, Depends, Header, HTTPException, status
import jwt
from pwdlib import PasswordHash
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import CITY_CENTERS, JWT_ALG, JWT_TTL_SECONDS, get_jwt_secret
from app.db import get_db
from app.guardrails import normalize_allergens, normalize_city, normalize_diet
from app.models import User
from app.services import svc_clear_cart

password_hasher = PasswordHash.recommended()
auth_router = APIRouter(prefix="/api", tags=["auth"])


def create_access_token(user_id: str) -> str:
    now = datetime.now(timezone.utc)
    payload = {
        "sub": user_id,
        "iat": int(now.timestamp()),
        "exp": int((now + timedelta(seconds=JWT_TTL_SECONDS)).timestamp()),
    }
    return jwt.encode(payload, get_jwt_secret(), algorithm=JWT_ALG)


def decode_access_token(token: str) -> str:
    try:
        payload = jwt.decode(token, get_jwt_secret(), algorithms=[JWT_ALG])
        user_id = payload.get("sub")
        if not isinstance(user_id, str) or not user_id:
            raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Invalid token")
        return user_id
    except jwt.PyJWTError as exc:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED, detail="Invalid or expired token"
        ) from exc


async def load_user_by_token(token: str, db: AsyncSession) -> User:
    user_id = decode_access_token(token)
    user = (await db.execute(select(User).where(User.id == user_id))).scalar_one_or_none()
    if user is None:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="User not found")
    return user


async def get_current_user(
    authorization: str | None = Header(default=None),
    db: AsyncSession = Depends(get_db),
) -> User:
    parts = authorization.strip().split(" ", 1) if authorization else []
    token = parts[1].strip() if len(parts) == 2 and parts[0].lower() == "bearer" else ""
    if not token:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Missing Authorization: Bearer <token> header",
        )
    return await load_user_by_token(token, db)


def serialize_user(user: User) -> dict:
    return {
        "id": user.id,
        "email": user.email,
        "name": user.name,
        "city": user.city,
        "address": user.address,
        "lat": user.lat,
        "lng": user.lng,
        "diet": user.diet,
        "allergens": list(user.allergens or []),
        "budget": user.budget,
    }


def _check(fn, value):
    try:
        return fn(value)
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from exc


class SignupRequest(BaseModel):
    email: str = Field(..., min_length=3, max_length=255)
    password: str = Field(..., min_length=4, max_length=128)
    name: str = Field(default="Twiggy User", min_length=1, max_length=120)
    city: str = Field(default="Bengaluru")
    address: str | None = Field(default=None, max_length=255)
    lat: float | None = None
    lng: float | None = None
    diet: str = Field(default="veg")
    allergens: list[str] = Field(default_factory=list)
    budget: int = Field(default=500, ge=1, le=50000)


class LoginRequest(BaseModel):
    email: str = Field(..., min_length=3, max_length=255)
    password: str = Field(..., min_length=1, max_length=128)


class ProfileUpdateRequest(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=120)
    city: str | None = None
    address: str | None = Field(default=None, min_length=1, max_length=255)
    lat: float | None = None
    lng: float | None = None
    diet: str | None = None
    allergens: list[str] | None = None
    budget: int | None = Field(default=None, ge=1, le=50000)


class EvalTokenRequest(BaseModel):
    diet: str = Field(default="veg")
    allergens: list[str] = Field(default_factory=list)
    city: str = Field(default="Bengaluru")
    budget: int | float = Field(default=500, ge=-100000, le=100000)


@auth_router.post("/auth/signup", status_code=status.HTTP_201_CREATED)
async def signup(payload: SignupRequest, db: AsyncSession = Depends(get_db)) -> dict:
    email = payload.email.strip().lower()
    if "@" not in email:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Valid email required")

    city = _check(lambda c: normalize_city(c, strict=True), payload.city)
    default_lat, default_lng, default_addr = CITY_CENTERS[city]
    user = User(
        email=email,
        password_hash=password_hasher.hash(payload.password),
        name=payload.name.strip(),
        city=city,
        address=payload.address.strip() if payload.address else default_addr,
        lat=payload.lat if payload.lat is not None else default_lat,
        lng=payload.lng if payload.lng is not None else default_lng,
        diet=_check(normalize_diet, payload.diet),
        allergens=normalize_allergens(payload.allergens),
        budget=math.floor(payload.budget),
    )
    db.add(user)
    try:
        await db.commit()
    except IntegrityError as exc:
        await db.rollback()
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT, detail="Email already registered"
        ) from exc
    await db.refresh(user)
    return {"token": create_access_token(user.id), "user": serialize_user(user)}


@auth_router.post("/auth/login")
async def login(payload: LoginRequest, db: AsyncSession = Depends(get_db)) -> dict:
    user = (
        await db.execute(select(User).where(User.email == payload.email.strip().lower()))
    ).scalar_one_or_none()
    if (
        user is None
        or not user.password_hash.startswith("$")
        or not password_hasher.verify(payload.password, user.password_hash)
    ):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED, detail="Invalid email or password"
        )
    return {"token": create_access_token(user.id), "user": serialize_user(user)}


@auth_router.get("/profile")
async def get_profile(user: User = Depends(get_current_user)) -> dict:
    return serialize_user(user)


@auth_router.patch("/profile")
async def update_profile(
    payload: ProfileUpdateRequest,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> dict:
    city_changed = False
    if payload.name is not None:
        user.name = payload.name.strip()
    if payload.city is not None:
        old_default_addr = CITY_CENTERS.get(user.city, (0, 0, ""))[2]
        new_city = _check(lambda c: normalize_city(c, strict=True), payload.city)
        city_changed = new_city != user.city
        new_lat, new_lng, new_default_addr = CITY_CENTERS[new_city]
        user.city = new_city
        user.lat = payload.lat if payload.lat is not None else new_lat
        user.lng = payload.lng if payload.lng is not None else new_lng
        if payload.address is None and user.address == old_default_addr:
            user.address = new_default_addr
    if payload.address is not None:
        user.address = payload.address.strip()
    if payload.lat is not None:
        user.lat = payload.lat
    if payload.lng is not None:
        user.lng = payload.lng
    if payload.diet is not None:
        user.diet = _check(normalize_diet, payload.diet)
    if payload.allergens is not None:
        user.allergens = normalize_allergens(payload.allergens)
    if payload.budget is not None:
        user.budget = payload.budget

    await db.commit()
    await db.refresh(user)
    if city_changed:
        await svc_clear_cart(db, user)
    return serialize_user(user)


@auth_router.post("/eval/token")
async def create_eval_token(
    payload: EvalTokenRequest,
    db: AsyncSession = Depends(get_db),
) -> dict:
    """Required grader contract: creates a fresh isolated user and returns its bearer token."""
    city = _check(lambda c: normalize_city(c, strict=True), payload.city)
    default_lat, default_lng, default_addr = CITY_CENTERS[city]
    user = User(
        email=f"eval_{uuid.uuid4().hex}@twiggy.local",
        password_hash="!",
        name="Eval User",
        city=city,
        address=default_addr,
        lat=default_lat,
        lng=default_lng,
        diet=_check(normalize_diet, payload.diet),
        allergens=normalize_allergens(payload.allergens),
        budget=math.floor(payload.budget),
    )
    db.add(user)
    await db.commit()
    await db.refresh(user)
    return {"token": create_access_token(user.id)}
