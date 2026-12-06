#!/bin/sh
set -eu
here=$(cd "$(dirname "$0")" && pwd)
jar=${TLA2TOOLS:-$HOME/cloudflare/.context/tla/tla2tools.jar}
if [ ! -f "$jar" ] && [ -f "/tmp/tla2tools.jar" ]; then
  jar="/tmp/tla2tools.jar"
fi
if [ -n "${JAVA:-}" ]; then
  java="$JAVA"
elif [ -x /opt/homebrew/opt/openjdk/bin/java ]; then
  java=/opt/homebrew/opt/openjdk/bin/java
else
  java=$(command -v java)
fi

ALL_SPECS="AuthOriginGuard SessionLifecycle ChatStreamingTurn DecisionAttention JobSchedule CanvasBoard SporeRuntime LaptopConnection RecipeTrust"
ALL_MUTANTS="mutants/AuthBridgeReplay mutants/SessionDeadScanKillsLiveTurn mutants/ChatGhostLayerDuplicate mutants/DecisionDoubleAnswer mutants/JobPauseNoGuard mutants/CanvasWidgetUnsandboxed mutants/SporeTaintedEgress mutants/LaptopNoGenCheck mutants/RecipeRunPending"

mode="specs"
if [ "${1:-}" = "--mutants" ]; then
  mode="mutants"
  shift
elif [ "${1:-}" = "--all" ]; then
  mode="all"
  shift
fi

if [ "$#" -gt 0 ]; then
  specs="$*"
else
  specs="$ALL_SPECS"
fi

status=0
metaroot=$(mktemp -d "${TMPDIR:-/tmp}/myax-tlc.XXXXXX")
trap 'rm -rf "$metaroot"' EXIT

run_spec() {
  spec="$1"
  out=$("$java" -XX:+UseParallelGC -cp "$jar" tlc2.TLC -workers 1 -deadlock -config "$here/$spec.cfg" "$here/$spec.tla" -metadir "$metaroot/$(echo "$spec" | tr '/' '_')" 2>&1) || true
  if printf '%s' "$out" | grep -q "Model checking completed. No error has been found."; then
    states=$(printf '%s' "$out" | sed -n 's/.* \([0-9]*\) distinct states found.*/\1/p' | tail -1)
    echo "PASS $spec ($states distinct states)"
  else
    echo "FAIL $spec"
    printf '%s\n' "$out" | sed -n '/Error:/,/^Finished/p' | grep -v "^Starting\|^Finished" | head -40
    status=1
  fi
}

run_mutant() {
  mut="$1"
  out=$("$java" -XX:+UseParallelGC -cp "$jar" tlc2.TLC -workers 1 -deadlock -config "$here/$mut.cfg" "$here/$mut.tla" -metadir "$metaroot/$(echo "$mut" | tr '/' '_')" 2>&1) || true
  if printf '%s' "$out" | grep -q "is violated"; then
    inv=$(printf '%s\n' "$out" | grep -m1 "is violated" | sed 's/^Error: //')
    echo "CAUGHT $mut ($inv)"
  else
    echo "MISSED MUTANT $mut (expected invariant violation!)"
    printf '%s\n' "$out" | tail -25
    status=1
  fi
}

if [ "$mode" = "specs" ] || [ "$mode" = "all" ]; then
  for spec in $specs; do
    run_spec "$spec"
  done
fi

if [ "$mode" = "mutants" ] || [ "$mode" = "all" ]; then
  for mut in $ALL_MUTANTS; do
    run_mutant "$mut"
  done
fi

exit $status
