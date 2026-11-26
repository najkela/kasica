import { SituationSpecification, type SituationContext, type SituationHandler } from '@mozaik-ai/core';

/** Matches one event type (or several). */
export class OnEvent extends SituationSpecification {
  private readonly types: Set<string>;
  constructor(...types: string[]) {
    super();
    this.types = new Set(types);
  }
  isSatisfiedBy({ event }: SituationContext): boolean {
    return this.types.has(event.type);
  }
}

/** Matches events produced by the participant itself. */
export class FromSelf extends SituationSpecification {
  isSatisfiedBy({ event, participant }: SituationContext): boolean {
    return event.producerId === participant.getId();
  }
}

export class AnyEvent extends SituationSpecification {
  isSatisfiedBy(): boolean {
    return true;
  }
}

export function handler(
  specification: SituationSpecification,
  apply: (ctx: SituationContext) => void,
): SituationHandler {
  return { specification, processor: { apply } };
}
