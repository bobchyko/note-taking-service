# Before you run this

Running a stranger's repository is a real risk: fake job interviews and take-home projects are used to attack developers. You should not have to take our word that this one is safe, so this page says what it runs and how to check.

## Look before you clone

You can check all of this on GitHub, if you have access to the repository there, without downloading anything:

- **What runs:** [docker-compose.yml](../docker-compose.yml), [Dockerfile](../Dockerfile) and the `scripts` in [package.json](../package.json). There are no `preinstall`, `postinstall` or `prepare` scripts.
- **Nothing starts by itself:** there are no VS Code tasks, dev container settings or Git hooks in the repository. If your editor asks whether you trust the folder, you can say no and still read everything.
- **What it depends on:** [package-lock.json](../package-lock.json) pins every package to an exact version and checksum, all from the public npm registry. The Node and Postgres base images are official ones, but are pinned only to a major version.
- **Automated checks:** the Actions tab shows the [security workflow](../.github/workflows/security.yml), which looks for known vulnerabilities, secrets and Dockerfile mistakes, and lists the packages in the app image. [What it does not cover](development.md#continuous-integration) is written down too.

## The safest way to run it

Use a disposable virtual machine or a cloud environment such as GitHub Codespaces if you can. Otherwise use `docker compose up`, not `npm` on your own machine. With Docker Compose:

- Dependencies are installed and the code runs inside containers, not directly on your machine.
- No folder from your machine is mounted into a container, and neither is the Docker socket.
- The app runs as an unprivileged user with a read-only file system and no Linux capabilities, and cannot gain new privileges.
- Both ports are reachable only from your own machine.
- It needs no accounts, keys or real passwords. Use only the demo logins.

Afterwards, `docker compose down -v --rmi local` removes the containers, the data and the app image. The downloaded base images and Docker's build cache stay. If nothing else of yours uses them, `docker image rm postgres:17-alpine node:24-alpine` removes the images.

## If you use npm

[.npmrc](../.npmrc) turns off install scripts, so `npm ci` does not run code from dependencies. That is the usual way a malicious package attacks the person installing it. It also blocks an install-time analytics script in `@scarf/scarf`, which Swagger UI depends on.

`npm run dev` and `npm test` do run this project and its dependencies directly on your machine, with your user's access. `npm test` also uses your Docker to start a temporary Postgres, plus a small cleanup container that is given access to the Docker socket. While the tests run, both listen on random ports that other machines on your network may be able to reach. If you would rather not allow that, read the test results in the Actions tab instead.

## What this does not prove

- Automated scans find known problems. They cannot show that code is harmless.
- Containers reduce risk but are not a perfect barrier. These can still reach the internet, and may be able to reach services running on your machine or network.
- We wrote this page ourselves, so check the linked files instead of trusting the summary.
