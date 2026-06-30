import { Global, Module } from '@nestjs/common';
import { EventEmitterModule } from '@nestjs/event-emitter';

/**
 * Global in-process domain-event bus (design "Reliable Asynchronous Processing"
 * > In-process domain-event bus).
 *
 * Wraps NestJS `EventEmitterModule` (EventEmitter2) so domain modules can inject
 * `EventEmitter2` to emit {@link Stage3RecordedEvent}, {@link ShortfallDetectedEvent},
 * and {@link DiscrepancyRecordedEvent}, and declare handlers with `@OnEvent(...)`.
 *
 * Handlers run synchronously in-process — this is coordination within the
 * modular monolith, NOT a message broker / microservice tier (Req 25.1).
 *
 * Marked `@Global` so every domain module can emit/handle events without
 * re-importing this module.
 */
@Global()
@Module({
  imports: [
    EventEmitterModule.forRoot({
      // Use dotted event names (e.g. "shortfall.detected") as hierarchical topics.
      wildcard: true,
      delimiter: '.',
      // Surface listener errors instead of swallowing them so a failing handler
      // (e.g. an outbox write) propagates and rolls back the caller's transaction.
      ignoreErrors: false,
    }),
  ],
  exports: [EventEmitterModule],
})
export class EventsModule {}
