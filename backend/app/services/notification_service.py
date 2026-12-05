"""Automated alert evaluation and deduplicated notification service."""

from datetime import date
from decimal import Decimal
from typing import Iterable, List, Optional

from sqlalchemy import select, update
from sqlalchemy.orm import Session

from app.models.domain import Category, InventoryItem, Notification, NotificationType


def _upsert_unread_notification(
    db: Session,
    *,
    household_id: int,
    notification_type: NotificationType,
    title: str,
    message: str,
    related_entity_type: str,
    related_entity_id: int,
) -> Notification:
    """Create a notification unless an unread alert for the same entity/type already exists."""
    existing = db.scalar(
        select(Notification).where(
            Notification.household_id == household_id,
            Notification.notification_type == notification_type,
            Notification.related_entity_type == related_entity_type,
            Notification.related_entity_id == related_entity_id,
            Notification.is_read.is_(False),
        )
    )
    if existing is not None:
        existing.title = title
        existing.message = message
        return existing

    notification = Notification(
        household_id=household_id,
        notification_type=notification_type,
        title=title,
        message=message,
        related_entity_type=related_entity_type,
        related_entity_id=related_entity_id,
        is_read=False,
    )
    db.add(notification)
    return notification


def _resolve_notifications(
    db: Session,
    *,
    household_id: int,
    related_entity_type: str,
    related_entity_id: int,
    notification_types: Iterable[NotificationType],
) -> None:
    """Mark obsolete unread notifications as read when a condition recovers."""
    types_list = list(notification_types)
    if not types_list:
        return
    db.execute(
        update(Notification)
        .where(
            Notification.household_id == household_id,
            Notification.related_entity_type == related_entity_type,
            Notification.related_entity_id == related_entity_id,
            Notification.notification_type.in_(types_list),
            Notification.is_read.is_(False),
        )
        .values(is_read=True)
    )


def _get_expiry_alert_window(db: Session, item: InventoryItem) -> int:
    if item.category is not None:
        return item.category.default_expiry_alert_days
    if item.category_id is not None:
        alert_days: Optional[int] = db.scalar(
            select(Category.default_expiry_alert_days).where(Category.id == item.category_id)
        )
        if alert_days is not None:
            return alert_days
    return 7


def evaluate_item_alerts(
    db: Session,
    household_id: int,
    item: InventoryItem,
) -> List[Notification]:
    """Evaluate stock, expiry, and warranty rules for an item and emit deduplicated alerts."""
    if item.is_deleted:
        _resolve_notifications(
            db,
            household_id=household_id,
            related_entity_type="inventory_item",
            related_entity_id=item.id,
            notification_types=[
                NotificationType.OUT_OF_STOCK,
                NotificationType.LOW_STOCK,
                NotificationType.EXPIRY_SOON,
                NotificationType.EXPIRED,
                NotificationType.WARRANTY_EXPIRY,
            ],
        )
        return []

    generated: List[Notification] = []
    qty = item.current_quantity or Decimal("0")
    threshold = item.min_threshold or Decimal("0")
    unit_label = item.unit.value if hasattr(item.unit, "value") else str(item.unit)

    # 1. Stock level alerts
    if qty <= Decimal("0"):
        _resolve_notifications(
            db,
            household_id=household_id,
            related_entity_type="inventory_item",
            related_entity_id=item.id,
            notification_types=[NotificationType.LOW_STOCK],
        )
        generated.append(
            _upsert_unread_notification(
                db,
                household_id=household_id,
                notification_type=NotificationType.OUT_OF_STOCK,
                title=f"Out of stock: {item.name}",
                message=f"{item.name} has reached 0 {unit_label}. Add it to your shopping list to restock.",
                related_entity_type="inventory_item",
                related_entity_id=item.id,
            )
        )
    elif threshold > Decimal("0") and qty <= threshold:
        _resolve_notifications(
            db,
            household_id=household_id,
            related_entity_type="inventory_item",
            related_entity_id=item.id,
            notification_types=[NotificationType.OUT_OF_STOCK],
        )
        generated.append(
            _upsert_unread_notification(
                db,
                household_id=household_id,
                notification_type=NotificationType.LOW_STOCK,
                title=f"Low stock: {item.name}",
                message=f"{item.name} is down to {qty:g} {unit_label} (min threshold: {threshold:g} {unit_label}).",
                related_entity_type="inventory_item",
                related_entity_id=item.id,
            )
        )
    else:
        _resolve_notifications(
            db,
            household_id=household_id,
            related_entity_type="inventory_item",
            related_entity_id=item.id,
            notification_types=[NotificationType.OUT_OF_STOCK, NotificationType.LOW_STOCK],
        )

    # 2. Expiry alerts
    today = date.today()
    if item.expiry_date is not None:
        days_until = (item.expiry_date - today).days
        alert_window = _get_expiry_alert_window(db, item)

        if days_until < 0:
            _resolve_notifications(
                db,
                household_id=household_id,
                related_entity_type="inventory_item",
                related_entity_id=item.id,
                notification_types=[NotificationType.EXPIRY_SOON],
            )
            generated.append(
                _upsert_unread_notification(
                    db,
                    household_id=household_id,
                    notification_type=NotificationType.EXPIRED,
                    title=f"Expired: {item.name}",
                    message=f"{item.name} expired {abs(days_until)} day(s) ago on {item.expiry_date.isoformat()}.",
                    related_entity_type="inventory_item",
                    related_entity_id=item.id,
                )
            )
        elif days_until <= alert_window:
            _resolve_notifications(
                db,
                household_id=household_id,
                related_entity_type="inventory_item",
                related_entity_id=item.id,
                notification_types=[NotificationType.EXPIRED],
            )
            when_text = "today" if days_until == 0 else f"in {days_until} day(s)"
            generated.append(
                _upsert_unread_notification(
                    db,
                    household_id=household_id,
                    notification_type=NotificationType.EXPIRY_SOON,
                    title=f"Expiring soon: {item.name}",
                    message=f"{item.name} expires {when_text} ({item.expiry_date.isoformat()}).",
                    related_entity_type="inventory_item",
                    related_entity_id=item.id,
                )
            )
        else:
            _resolve_notifications(
                db,
                household_id=household_id,
                related_entity_type="inventory_item",
                related_entity_id=item.id,
                notification_types=[NotificationType.EXPIRED, NotificationType.EXPIRY_SOON],
            )

    # 3. Warranty expiry alert (30-day window)
    if item.warranty_end_date is not None:
        warranty_days = (item.warranty_end_date - today).days
        if 0 <= warranty_days <= 30:
            generated.append(
                _upsert_unread_notification(
                    db,
                    household_id=household_id,
                    notification_type=NotificationType.WARRANTY_EXPIRY,
                    title=f"Warranty ending soon: {item.name}",
                    message=f"Warranty for {item.name} ends in {warranty_days} day(s) on {item.warranty_end_date.isoformat()}.",
                    related_entity_type="inventory_item",
                    related_entity_id=item.id,
                )
            )

    return generated
