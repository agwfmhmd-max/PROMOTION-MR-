-- Developer: Mohamed Dah Agove
-- استعلام الإشعارات الأكثر تكراراً (promotion_id + ترتيب created_at تنازلياً + limit) يستفيد من فهرس مركّب عند الضغط.
create index if not exists notifications_promotion_created_idx on public.notifications (promotion_id, created_at desc);
