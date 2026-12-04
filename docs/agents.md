# Connect a company agent

Pair Mango through your Business as the installation owner. Connect your agent
to `/mcp` on your Mango installation using its Business-issued credential.
The endpoint returns HTTP 401 and a protected-resource metadata challenge
until the client presents a valid credential. Review grants, policy and the
audit trail at `/agents` while signed in as the owner.

## Available tools

| Tool | Scope | Effect | Policy class | Contract |
| --- | --- | --- | --- | --- |
| `mango.setup.status` | `setup:read` | Read only | standard | MGMT-001 |

Call `mango.setup.status` with an empty object to see whether the owner has
been claimed and a sender profile has been saved.
Configure the mail connection through the installation settings.

<!-- Tool table generated from agent-surface.json. -->
