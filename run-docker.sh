#!/bin/bash

# Configuration
GITHUB_USER="jsoehner"
DOCKER_USER=${DOCKER_USER:-"jsoehner"}
REPO_NAME="dbsc-express-demo"

# Image URLs
GHCR_IMAGE="ghcr.io/$GITHUB_USER/$REPO_NAME:latest"
DOCKERHUB_IMAGE="docker.io/$DOCKER_USER/$REPO_NAME:latest"
LOCAL_IMAGE="$REPO_NAME:local"

# Argument parsing
if [ "$1" == "ghcr" ]; then
    TARGET_IMAGE=$GHCR_IMAGE
elif [ "$1" == "dockerhub" ] || [ "$1" == "docker.io" ]; then
    TARGET_IMAGE=$DOCKERHUB_IMAGE
elif [ "$1" == "local" ]; then
    TARGET_IMAGE=$LOCAL_IMAGE
else
    echo "Usage: ./run-docker.sh [ghcr | dockerhub | local]"
    echo ""
    echo "  ghcr      - Pulls and runs from GitHub Container Registry ($GHCR_IMAGE)"
    echo "  dockerhub - Pulls and runs from Docker Hub ($DOCKERHUB_IMAGE)"
    echo "  local     - Runs the locally built image ($LOCAL_IMAGE)"
    echo ""
    echo "Note: To use a different Docker Hub username, set the DOCKER_USER env var."
    echo "Example: DOCKER_USER=myusername ./run-docker.sh dockerhub"
    exit 1
fi

echo "🔐 Removing existing certificates and generating new ones..."
rm -rf certs
mkdir certs
openssl req -nodes -new -x509 -keyout certs/server.key -out certs/server.cert -days 365 -subj "/CN=localhost"

if [ "$1" != "local" ]; then
    echo "🚀 Pulling latest image from $TARGET_IMAGE..."
    docker pull $TARGET_IMAGE
else
    echo "🚀 Using local image $TARGET_IMAGE..."
fi

echo ""
echo "🔒 Starting DBSC Demo Container..."
echo "Access the app at: https://localhost:3000"
echo "Press Ctrl+C to stop the container."
echo "--------------------------------------------------------"
# Generate a random session secret if one isn't provided (C1 fix). The secret
# is never baked into the image; it is injected at runtime. A fresh random
# secret per run means sessions don't persist across runs — acceptable for a
# demo. Set BETTER_AUTH_SECRET to use a fixed secret.
AUTH_SECRET="${BETTER_AUTH_SECRET:-$(openssl rand -hex 32)}"

# Run the container
# --rm: Automatically remove the container when it exits
# -p: Map port 3000
# -e BETTER_AUTH_SECRET: session signing secret (required; see C1 fix)
docker run -p 3000:3000 --rm -e BETTER_AUTH_SECRET="$AUTH_SECRET" $TARGET_IMAGE
