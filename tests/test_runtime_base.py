"""Fresh generated projects retain the maintained OS input and exact Node version."""
import json
import shutil
import tempfile
import unittest
from pathlib import Path

from test_repository import ROOT, repo


class GeneratedRuntime(unittest.TestCase):
    def test_generated_project_uses_the_pinned_runtime_without_changing_node_or_entrypoint(self):
        with tempfile.TemporaryDirectory() as temp:
            generated = Path(temp) / 'generated'
            shutil.copytree(ROOT, generated, ignore=shutil.ignore_patterns('.git', 'node_modules', '.next', '__pycache__'))
            original = (ROOT / '.neander/Dockerfile').read_bytes()
            repo.initialize_project(generated, 'neanderhq/runtime-fixture', 'Runtime fixture', 'a' * 40)
            dockerfile = (generated / '.neander/Dockerfile').read_text()
            self.assertEqual((generated / '.neander/Dockerfile').read_bytes(), original)
            self.assertRegex(dockerfile, r'ARG NEANDER_RUNTIME_BASE=alpine:3\.24@sha256:[a-f0-9]{64}\n')
            self.assertIn('FROM ${NEANDER_RUNTIME_BASE} AS runtime', dockerfile)
            self.assertRegex(dockerfile, r'FROM node:24\.22\.3-alpine3\.24@sha256:[a-f0-9]{64} AS build')
            self.assertIn('COPY --from=build /usr/local/bin/node /usr/local/bin/node', dockerfile)
            self.assertIn('USER node', dockerfile)
            self.assertIn('apk upgrade --no-cache', dockerfile)
            self.assertNotRegex(dockerfile, r'(libssl|libcrypto|openssl)[^\n]*[>=][0-9]')
            self.assertEqual(json.loads((generated / '.neander/runtime-base.json').read_text()), {'profile': 'alpine-3-24'})
            self.assertEqual((generated / '.neander/entrypoint.sh').read_bytes(), (ROOT / '.neander/entrypoint.sh').read_bytes())
            self.assertEqual(json.loads((generated / 'package.json').read_text())['name'], 'runtime-fixture')
