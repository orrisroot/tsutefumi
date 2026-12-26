# Security Policy

## Reporting a Vulnerability

Please report vulnerabilities privately, not in a public issue or pull request:

1. Open the [Security tab](https://github.com/orrisroot/tsutefumi/security) of this repository.
2. Choose **Report a vulnerability** and describe the problem.

Include the affected version, the relevant settings, and the steps to reproduce it. Leave out API keys and other secrets, such as the contents of your `providers.json`.

## Supported Versions

Fixes are made for the latest release only. Older releases do not receive separate fixes, so please update before reporting.

## Security Model

TsuteFumi is designed for restricted networks, and some protections are left to the deployment on purpose:

- **Authentication is the reverse proxy's responsibility.** The app has no login of its own. Without an authenticating proxy, everyone who can reach the server can use the configured LLM and speech services. This is not a vulnerability by itself; bypassing `TRUSTED_AUTH_USER_HEADER` when it is configured as documented is.
- **History, rules, and glossaries are stored unencrypted in the browser.** People who share a browser profile can read them. Private Mode keeps new translations out of that storage.
- **Text, images, and audio are sent to the services configured in `providers.json`.** What those services do with them is outside the scope of this project.

See the [deployment guide](docs/deployment.md) for the recommended proxy, host, and container settings.
