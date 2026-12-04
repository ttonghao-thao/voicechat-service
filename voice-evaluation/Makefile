OUT ?= ../state/voice-evaluation/manual
PREVIOUS ?=
EXPLORATION ?= exploration.json
RUN = node run.mjs "$(OUT)"

.PHONY: eval-smoke eval-completeness eval-duplex eval-tools eval-ui eval-explore eval-all eval-transcribe eval-compare
eval-smoke:
	$(RUN) BASIC-001 SEC-001
eval-completeness:
	$(RUN) CONTENT-001
eval-duplex:
	$(RUN) DUPLEX-001 DUPLEX-002 DUPLEX-003
eval-tools:
	$(RUN) TOOL-001 TOOL-002 TOOL-003 TOOL-004
eval-ui:
	$(RUN) UI-001 UI-004
eval-explore:
	VOICE_EVAL_SCENARIOS="$(EXPLORATION)" $(RUN) $(CASES)
eval-all:
	$(RUN)
eval-transcribe:
	node transcribe.mjs "$(OUT)"
eval-compare:
	node report.mjs "$(OUT)" "$(PREVIOUS)"
