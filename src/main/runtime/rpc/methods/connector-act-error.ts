import type { ConnectorActErrorCode } from '../../../../shared/connector-action-contract'

/** A refusal whose code the CLI reads and whose message a bot can act on. */
export class ConnectorActError extends Error {
  constructor(
    readonly code: ConnectorActErrorCode,
    message: string
  ) {
    super(message)
  }
}
