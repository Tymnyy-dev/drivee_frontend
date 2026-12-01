# Аудит API Buddee

Проверено по исходникам трёх проектов. Для результатов запуска см. [отчёт](integration-test-report.md).

## HTTP Buddee Backend

| Метод | Контракт |
| --- | --- |
| GET /api/health | Публичный HTTP 200 с {"status":"ok"}. Обработчик не проверяет БД повторно. При старте процесс проверяет наличие прикладных таблиц. |
| POST /api/pricing/recommendation | Bearer из APP_ACTORS или DASHBOARD_TOKEN. JSON до 16 384 байт. Обязательны строковые orderId и createdAt с датой ISO и часовым поясом. Дополнительные поля описаны ниже. Ответ 200 — результат движка рекомендаций, включая pricing и economics. Ошибки 400, 401, 413, 415 и 500. |
| GET /api/orders | Снимок панели с заказами и событиями смен. |
| DELETE /api/orders | Удаляет историю заказов, обновляет сессии, возвращает 204. В проверке не вызывался. |
| GET /api/orders/:id/analytics | Аналитика конкретного заказа. |
| GET /api/pricing | Сводка статистики цен. |
| GET /api/analytics/zones | Зоны и расстояния. |
| GET /api/analytics/stats | Спрос и рыночный пример по зоне или маршруту. |
| GET / HEAD для ресурсов панели | Статические ресурсы панели по зарегистрированным путям. |

Маршруты панели API требуют DASHBOARD_TOKEN и отвечают 503 при отсутствии настройки или 401 при несовпадении токена. В HTTP-диспетчере нет CORS-заголовков и обработки OPTIONS. Браузерный адаптер использует WebSocket. Дополнительные входы pricing включают routeDistanceKm, routeDurationMinutes, pickupDistanceKm, pickupDurationMinutes, passengerPrice, originZone, destinationZone и economics. Единицы перечислены в именах полей. Источники [HTTP](../../../buddee_backend-main/src/server/http.ts), [БД](../../../buddee_backend-main/src/server/database.ts), [ввод](../../../buddee_backend-main/src/pricing/recommendation-input.ts), [валидация HTTP](../../../buddee_backend-main/src/pricing/recommendation-http.ts).

## /ws/shift

Сервер ожидает текстовый JSON с type, event_id, ts и объектом payload. Виртуальный ts в формате YYYY-MM-DD HH:MM:SS. До начала смены обычные события отклоняются. Origin обязателен, по умолчанию разрешены http://localhost:5173 и http://127.0.0.1:5173. Список задаётся DRIVEE_ALLOWED_ORIGINS. Bearer на этом пути не проверяется. Контекст живёт в сокете. Ограничение фрейма 256 KiB задано как 256 × 1024 байт. Источники [Upgrade](../../../buddee_backend-main/src/server.ts), [диспетчер](../../../buddee_backend-main/src/assistant/socket.ts), [валидация](../../../buddee_backend-main/src/assistant/input.ts).

| Клиент | Payload и обработка |
| --- | --- |
| shift_start | shift_id, driver_id, passenger_in_car, filters, необязательный economics. filters содержит min_price, max_pickup_m и excluded_zones. Сбрасывает контекст, без отдельного ACK. |
| shift_end | {}. Сбрасывает контекст, без отдельного ACK. |
| feed_update | orders, полный снимок. До 500 уникальных order_id. В заказе также pickup_m, to_zone, trip_distance_m, trip_duration_s, passenger_price, необязательные pickup_duration_s и created_ts. driver_zone, radius_m, added_order_ids и removed_order_ids сервер не использует. |
| notification | order_id, price, pickup_m, ttl_s, order с данными поездки либо null для поиска в ленте. |
| notification_expired | order_id. |
| driver_state_changed | filters и passenger_in_car. |
| driver_utterance | text до 500 символов. Явный выбор через суффикс «заказ 101». Поля подсказок ID клиент может передать, но выбор сервер делает из своего контекста и текста. |
| audio_start, audio_end, audio_cancel, бинарные фреймы | Сервер отвечает audio_unsupported. STT и аудиофайлы ответов не реализованы. |

Ответы содержат reply_to_event_id и, для штатной обработки, ts входного события. assistant_message содержит action, order_id, bid, text, speak, has_audio, audio_mime. orders_skipped содержит items с order_id и reason. state_sync содержит filters, passenger_in_car или driver_decision с order_id, decision = accept/bid/skip и bid. error содержит code и message. Рекомендация требует economics, положительные длительность и расстояние поездки, длительность подачи при ненулевой дистанции подачи и подходящую историю. Источники [команды](../../../buddee_backend-main/src/assistant/commands/), [ответы](../../../buddee_backend-main/src/assistant/context.ts), [условия рекомендации](../../../buddee_backend-main/src/assistant/evaluate.ts).

## /ws и /dashboard/ws

На /ws без Authorization создаётся пассажирская сессия, с Bearer из APP_ACTORS доступна заданная роль, неверный заголовок получает 401. Начальные сообщения session.ready с actor и orders.snapshot с orders. Команды передают type и requestId. orders.list доступна обеим ролям. Водителю доступны shift.status, shift.start, shift.end, order.respond с orderId и decision accept/counter/decline (price для counter), order.complete назначенного заказа. Пассажиру доступны order.create с pickup, destination, price, order.select с orderId, driverId, price, и order.cancel с orderId. Ответы ack или error сопоставляются по requestId. Отдельный механизм исторических откликов использует REPLAY_DRIVER_KEY. /dashboard/ws обслуживает панель и проверяет токен панели после Upgrade. Источники [order socket](../../../buddee_backend-main/src/server/order-socket.ts), [схема запроса](../../../buddee_backend-main/src/domain/request.ts), [auth](../../../buddee_backend-main/src/server/auth.ts), [dashboard](../../../buddee_backend-main/src/server/dashboard.ts).

**Разрыв контракта исполнения.** CSV order_id и ID заказов из /ws относятся к разным потокам. Обработчик driver_utterance создаёт решение в контексте помощника. Для подтверждения реального отклика нужен order.respond с настоящим ID и ack, а назначение требует order.select. В CSV-сценарии нет привязки этих заказов и нет выполнения ставок через /ws. Источники [решение](../../../buddee_backend-main/src/assistant/commands/driver-utterance.ts), [операции](../../../buddee_backend-main/src/orders/mutations.ts).

## buddee_sim

GET / и статические ресурсы, GET/POST /login при настроенном доступе, GET /api/orders-range, POST /api/run, POST /api/run/:id/pause и /resume. Запуск отдаёт поток событий прогона. Обработчики запуска и управления требуют JSON и отклоняют Sec-Fetch-Site: cross-site. Реплей читает PostgreSQL и отправляет команды /ws. Источники [HTTP](../../../buddee_sim-main/src/simulator/http.ts), [доступ](../../../buddee_sim-main/src/simulator/access.ts), [транспорт](../../../buddee_sim-main/src/simulator/backend.ts).

В экспорте фронтенда колонки ts,speaker,order_id,action,bid,text,real_ts. ts — виртуальные часы смены, real_ts — локальные часы с миллисекундами в ранее использованном формате YYYY-MM-DD HH:MM:SS.SSS. При выбранной смене имя log_shift_<id>.csv. Источники [экспорт](../../src/core/logger.ts), [формат времени](../../src/core/time.ts).
