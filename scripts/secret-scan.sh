#!/usr/bin/env bash
# SPDX-License-Identifier: Apache-2.0
# Pre-push / manual secret scan.
# Usage:
#   scripts/secret-scan.sh --push-ref <remote_name> <local_ref> <local_sha> <remote_ref> <remote_sha>
#   scripts/secret-scan.sh --all-history
#   scripts/secret-scan.sh --staged
#   scripts/secret-scan.sh [tree]
# Exit 0 = clean/triaged; non-zero = secrets found or scanner failure.
set -uo pipefail
cd "$(git rev-parse --show-toplevel)" || exit 2

MODE="${1:-tree}"
CFG=".gitleaks.toml"
COVERAGE_UNPROVEN_RC=4
FALLBACK_INVOCATIONS=0
LAST_CONTENT_DETECTOR="changed-file-content"

if ! command -v gitleaks >/dev/null 2>&1; then
  echo "[secret-scan] FATAL: gitleaks not installed — cannot verify; blocking push (fail-closed)"
  exit 3
fi

is_zero_sha() {
  local sha="${1:-}"
  [[ "$sha" =~ ^0+$ ]]
}

run_git_diff_scan() {
  local ref_name="$1"
  local range_label="$2"
  local log_opts="$3"

  echo "[secret-scan] ref=${ref_name} range=${range_label} detector=git-diff (gitleaks git --log-opts)"
  gitleaks git --log-opts "$log_opts" --config "$CFG" --redact --no-banner .
}

collect_changed_files_for_commits() {
  local -n commit_ref=$1
  local commit
  local path
  local tmp
  declare -A seen=()
  local -a files=()

  for commit in "${commit_ref[@]}"; do
    tmp="$(mktemp)" || return 1
    if ! git -c core.quotePath=false diff-tree -m --root --no-commit-id --name-only -r -z --diff-filter=ACMR "$commit" >"$tmp"; then
      rm -f "$tmp"
      return 1
    fi

    while IFS= read -r -d '' path; do
      [[ -z "$path" ]] && continue
      [[ -n "${seen[$path]:-}" ]] && continue
      seen["$path"]=1
      files+=("$path")
    done <"$tmp"

    rm -f "$tmp"
  done

  if [[ "${#files[@]}" -eq 0 ]]; then
    return 0
  fi

  printf '%s\0' "${files[@]}"
}

run_full_tree_per_commit_fallback() {
  local ref_name="$1"
  local range_label="$2"
  local trigger_reason="$3"
  shift 3
  local -a commits=("$@")

  if [[ "${#commits[@]}" -eq 0 ]]; then
    echo "[secret-scan] FATAL ref=${ref_name} range=${range_label} detector=fallback-full-tree-per-commit fallback-error reason=no-commits trigger=${trigger_reason}"
    return "$COVERAGE_UNPROVEN_RC"
  fi

  local commit
  local idx=0
  local total="${#commits[@]}"

  for commit in "${commits[@]}"; do
    idx=$((idx + 1))
    local tmpdir
    tmpdir="$(mktemp -d)"

    if ! git archive "$commit" | tar -x -C "$tmpdir"; then
      rm -rf "$tmpdir"
      echo "[secret-scan] FATAL ref=${ref_name} range=${range_label} detector=fallback-full-tree-per-commit fallback-error reason=git-archive-failed:${commit} trigger=${trigger_reason}"
      return "$COVERAGE_UNPROVEN_RC"
    fi

    echo "[secret-scan] ref=${ref_name} range=${range_label} detector=fallback-full-tree-per-commit commit_index=${idx}/${total} commit=${commit} trigger=${trigger_reason}"
    gitleaks dir --config "$CFG" --redact --no-banner "$tmpdir"
    local rc=$?
    rm -rf "$tmpdir"

    if [[ "$rc" -eq 1 ]]; then
      echo "[secret-scan] BLOCKED ref=${ref_name} range=${range_label} detector=fallback-full-tree-per-commit commit=${commit} rc=${rc} trigger=${trigger_reason}"
      return 1
    fi

    if [[ "$rc" -ne 0 ]]; then
      echo "[secret-scan] FATAL ref=${ref_name} range=${range_label} detector=fallback-full-tree-per-commit fallback-error reason=gitleaks-dir-failed:${commit}:rc=${rc} trigger=${trigger_reason}"
      return "$COVERAGE_UNPROVEN_RC"
    fi
  done

  echo "[secret-scan] CLEAN ref=${ref_name} range=${range_label} detector=fallback-full-tree-per-commit commits_scanned=${total} trigger=${trigger_reason}"
  return 0
}

fail_coverage_unproven() {
  local ref_name="$1"
  local range_label="$2"
  local reason="$3"
  shift 3
  local -a commits=("$@")

  FALLBACK_INVOCATIONS=$((FALLBACK_INVOCATIONS + 1))
  local fire_id="$FALLBACK_INVOCATIONS"
  LAST_CONTENT_DETECTOR="fallback-full-tree-per-commit"

  echo "[secret-scan] ESCALATE ref=${ref_name} range=${range_label} detector=changed-file-content coverage-unproven reason=${reason} fallback=full-tree-per-commit fallback_fire=${fire_id}"

  run_full_tree_per_commit_fallback "$ref_name" "$range_label" "$reason" "${commits[@]}"
  local fallback_rc=$?

  if [[ "$fallback_rc" -eq 0 ]]; then
    echo "[secret-scan] ESCALATE-RESOLVED ref=${ref_name} range=${range_label} fallback=full-tree-per-commit fallback_fire=${fire_id} outcome=clean"
    return 0
  fi

  if [[ "$fallback_rc" -eq 1 ]]; then
    return 1
  fi

  echo "[secret-scan] FATAL ref=${ref_name} range=${range_label} detector=fallback-full-tree-per-commit fallback-error chain-exhausted reason=${reason} rc=${fallback_rc}"
  return "$COVERAGE_UNPROVEN_RC"
}

run_changed_file_content_scan() {
  local ref_name="$1"
  local range_label="$2"
  local local_sha="$3"
  local -n commit_ref=$4
  shift 4
  local -a changed_files=("$@")

  LAST_CONTENT_DETECTOR="changed-file-content"

  if [[ "${#changed_files[@]}" -eq 0 ]]; then
    echo "[secret-scan] ref=${ref_name} range=${range_label} detector=changed-file-content files_candidates=0 files_obligation=0 coverage=vacuous-complete reason=zero-changed-file-candidates"
    return 0
  fi

  if [[ "${#changed_files[@]}" -eq 1 && -z "${changed_files[0]}" ]]; then
    fail_coverage_unproven "$ref_name" "$range_label" "single-empty-changed-file-candidate" "${commit_ref[@]}"
    return $?
  fi

  local tmpdir
  tmpdir="$(mktemp -d)"

  local candidate_count=0
  local absent_at_local_count=0
  local obligation_count=0
  local copied_count=0
  local file
  local -a obligation_files=()

  for file in "${changed_files[@]}"; do
    if [[ -z "$file" ]]; then
      rm -rf "$tmpdir"
      fail_coverage_unproven "$ref_name" "$range_label" "empty-changed-file-candidate" "${commit_ref[@]}"
      return $?
    fi

    candidate_count=$((candidate_count + 1))

    local object_type
    object_type="$(git cat-file -t "${local_sha}:${file}" 2>/dev/null || true)"
    if [[ -z "$object_type" ]]; then
      absent_at_local_count=$((absent_at_local_count + 1))
      continue
    fi

    if [[ "$object_type" != "blob" ]]; then
      absent_at_local_count=$((absent_at_local_count + 1))
      continue
    fi

    obligation_files+=("$file")
    obligation_count=$((obligation_count + 1))
  done

  if [[ "$obligation_count" -eq 0 ]]; then
    rm -rf "$tmpdir"
    echo "[secret-scan] ref=${ref_name} range=${range_label} detector=changed-file-content files_candidates=${candidate_count} files_obligation=0 files_absent_at_local=${absent_at_local_count} coverage=vacuous-complete reason=zero-content-obligation"
    return 0
  fi

  for file in "${obligation_files[@]}"; do
    if ! mkdir -p "${tmpdir}/$(dirname "$file")"; then
      rm -rf "$tmpdir"
      fail_coverage_unproven "$ref_name" "$range_label" "mkdir-failed:${file}" "${commit_ref[@]}"
      return $?
    fi

    if ! git show "${local_sha}:${file}" >"${tmpdir}/${file}"; then
      rm -rf "$tmpdir"
      fail_coverage_unproven "$ref_name" "$range_label" "git-show-failed:${file}" "${commit_ref[@]}"
      return $?
    fi

    copied_count=$((copied_count + 1))
  done

  if [[ "$copied_count" -ne "$obligation_count" ]]; then
    rm -rf "$tmpdir"
    fail_coverage_unproven "$ref_name" "$range_label" "obligation-copy-mismatch:${obligation_count}:${copied_count}" "${commit_ref[@]}"
    return $?
  fi

  echo "[secret-scan] ref=${ref_name} range=${range_label} detector=changed-file-content files_candidates=${candidate_count} files_obligation=${obligation_count} files_absent_at_local=${absent_at_local_count} files_copied=${copied_count}"
  gitleaks dir --config "$CFG" --redact --no-banner "$tmpdir"
  local rc=$?
  rm -rf "$tmpdir"
  return "$rc"
}

derive_push_range() {
  local remote_name="$1"
  local local_sha="$2"
  local remote_sha="$3"
  local -n commits_out=$4
  local -n log_opts_out=$5
  local -n range_label_out=$6

  # shellcheck disable=SC2034
  commits_out=()
  # shellcheck disable=SC2034
  log_opts_out=""
  # shellcheck disable=SC2034
  range_label_out=""

  local tmp

  if is_zero_sha "$remote_sha"; then
    local -a remote_refs=()
    tmp="$(mktemp)" || return 1
    if ! git for-each-ref --format='%(refname)' "refs/remotes/${remote_name}" >"$tmp"; then
      rm -f "$tmp"
      return 1
    fi
    mapfile -t remote_refs <"$tmp"
    rm -f "$tmp"

    if [[ "${#remote_refs[@]}" -eq 0 ]]; then
      tmp="$(mktemp)" || return 1
      if ! git rev-list "$local_sha" >"$tmp"; then
        rm -f "$tmp"
        return 1
      fi
      # shellcheck disable=SC2034
      mapfile -t commits_out <"$tmp"
      rm -f "$tmp"
      # shellcheck disable=SC2034
      log_opts_out="$local_sha"
      # shellcheck disable=SC2034
      range_label_out="new-branch:${local_sha} (remote=${remote_name} has no refs)"
    else
      tmp="$(mktemp)" || return 1
      if ! git rev-list "$local_sha" --not "${remote_refs[@]}" >"$tmp"; then
        rm -f "$tmp"
        return 1
      fi
      # shellcheck disable=SC2034
      mapfile -t commits_out <"$tmp"
      rm -f "$tmp"
      # shellcheck disable=SC2034
      log_opts_out="$local_sha --not ${remote_refs[*]}"
      # shellcheck disable=SC2034
      range_label_out="new-branch:${local_sha} --not refs/remotes/${remote_name}/*"
    fi
  else
    local range
    range="${remote_sha}..${local_sha}"
    tmp="$(mktemp)" || return 1
    if ! git rev-list "$range" >"$tmp"; then
      rm -f "$tmp"
      return 1
    fi
    # shellcheck disable=SC2034
    mapfile -t commits_out <"$tmp"
    rm -f "$tmp"
    # shellcheck disable=SC2034
    log_opts_out="$range"
    # shellcheck disable=SC2034
    range_label_out="$range"
  fi

  return 0
}

scan_push_ref() {
  local remote_name="$1"
  local local_ref="$2"
  local local_sha="$3"
  local remote_ref="$4"
  local remote_sha="$5"

  FALLBACK_INVOCATIONS=0
  LAST_CONTENT_DETECTOR="changed-file-content"

  if is_zero_sha "$local_sha"; then
    echo "[secret-scan] ref=${local_ref} action=delete remote_ref=${remote_ref} — skipping secret scan"
    return 0
  fi

  local range_label
  local log_opts
  local -a commits=()

  if ! derive_push_range "$remote_name" "$local_sha" "$remote_sha" commits log_opts range_label; then
    echo "[secret-scan] FATAL ref=${local_ref} stage=derive-push-range reason=git-failed"
    return 3
  fi

  if [[ "${#commits[@]}" -eq 0 ]]; then
    echo "[secret-scan] ref=${local_ref} range=${range_label} CLEAN (no commits in pushed range) fallback_invocations=${FALLBACK_INVOCATIONS}"
    return 0
  fi

  local rc_git=0
  run_git_diff_scan "$local_ref" "$range_label" "$log_opts" || rc_git=$?

  local changed_files_tmp
  changed_files_tmp="$(mktemp)" || return 3
  if ! collect_changed_files_for_commits commits >"$changed_files_tmp"; then
    rm -f "$changed_files_tmp"
    echo "[secret-scan] FATAL ref=${local_ref} range=${range_label} stage=collect-changed-files reason=git-failed"
    return 3
  fi

  local -a changed_files=()
  if ! mapfile -d '' -t changed_files <"$changed_files_tmp"; then
    rm -f "$changed_files_tmp"
    echo "[secret-scan] FATAL ref=${local_ref} range=${range_label} stage=read-changed-files reason=mapfile-failed"
    return 3
  fi
  rm -f "$changed_files_tmp"

  local rc_content=0
  # IMPORTANT: git-diff CLEAN does not satisfy content coverage obligations.
  # The content path must prove (or restore via fallback) its own coverage.
  run_changed_file_content_scan "$local_ref" "$range_label" "$local_sha" commits "${changed_files[@]}" || rc_content=$?

  if [[ "$rc_content" -ne 0 ]]; then
    echo "[secret-scan] BLOCKED ref=${local_ref} range=${range_label} detector=${LAST_CONTENT_DETECTOR} rc=${rc_content} fallback_invocations=${FALLBACK_INVOCATIONS}"
    return "$rc_content"
  fi

  if [[ "$rc_git" -ne 0 ]]; then
    echo "[secret-scan] BLOCKED ref=${local_ref} range=${range_label} detector=git-diff rc=${rc_git} fallback_invocations=${FALLBACK_INVOCATIONS}"
    return "$rc_git"
  fi

  echo "[secret-scan] CLEAN ref=${local_ref} range=${range_label} fallback_invocations=${FALLBACK_INVOCATIONS}"
  return 0
}

enumerate_push_scope() {
  local remote_name="$1"
  local local_ref="$2"
  local local_sha="$3"
  local remote_ref="$4"
  local remote_sha="$5"

  # Keep the full push-ref tuple positional mapping explicit in this function.
  : "$remote_ref"

  if is_zero_sha "$local_sha"; then
    local delete_range
    delete_range="${remote_sha}..${local_sha}"
    echo "[secret-scan] scope ref=${local_ref} range=${delete_range} commits=0 paths=0 action=delete" >&2
    return 0
  fi

  local range_label
  local log_opts
  local -a commits=()
  if ! derive_push_range "$remote_name" "$local_sha" "$remote_sha" commits log_opts range_label; then
    echo "[secret-scan] FATAL ref=${local_ref} stage=derive-push-range reason=git-failed" >&2
    return 3
  fi

  local changed_files_tmp
  changed_files_tmp="$(mktemp)" || return 3
  if ! collect_changed_files_for_commits commits >"$changed_files_tmp"; then
    rm -f "$changed_files_tmp"
    echo "[secret-scan] FATAL ref=${local_ref} range=${range_label} stage=collect-changed-files reason=git-failed" >&2
    return 3
  fi

  local -a changed_files=()
  if ! mapfile -d '' -t changed_files <"$changed_files_tmp"; then
    rm -f "$changed_files_tmp"
    echo "[secret-scan] FATAL ref=${local_ref} range=${range_label} stage=read-changed-files reason=mapfile-failed" >&2
    return 3
  fi
  rm -f "$changed_files_tmp"

  if [[ "${#changed_files[@]}" -gt 0 ]]; then
    printf '%s\0' "${changed_files[@]}"
  fi

  echo "[secret-scan] scope ref=${local_ref} range=${range_label} commits=${#commits[@]} paths=${#changed_files[@]}" >&2
  return 0
}

case "$MODE" in
  --enumerate-scope)
    if [[ "$#" -ne 6 ]]; then
      echo "[secret-scan] FATAL: --enumerate-scope requires 5 args: <remote_name> <local_ref> <local_sha> <remote_ref> <remote_sha>" >&2
      exit 2
    fi
    enumerate_push_scope "$2" "$3" "$4" "$5" "$6"
    exit $? ;;
  --push-ref)
    if [[ "$#" -ne 6 ]]; then
      echo "[secret-scan] FATAL: --push-ref requires 5 args: <remote_name> <local_ref> <local_sha> <remote_ref> <remote_sha>"
      exit 2
    fi
    scan_push_ref "$2" "$3" "$4" "$5" "$6"
    exit $? ;;
  --all-history)
    echo "[secret-scan] full-history audit scan (blocking): gitleaks detect --redact"
    gitleaks detect --source . --config "$CFG" --redact --no-banner
    rc=$?
    if [ "$rc" -eq 0 ]; then
      echo "[secret-scan] AUDIT CLEAN — no secrets found"
      exit 0
    fi
    if [ "$rc" -eq 1 ]; then
      echo "[secret-scan] AUDIT FINDINGS — blocking mode"
      exit 1
    fi
    echo "[secret-scan] AUDIT ERROR — scan failed (rc=$rc)"
    exit "$rc" ;;
  --staged)
    echo "[secret-scan] staged scan (gitleaks git --staged --redact)"
    gitleaks git --staged --config "$CFG" --redact --no-banner . ;;
  *)
    echo "[secret-scan] working-tree + history scan (gitleaks detect --redact)"
    gitleaks detect --source . --config "$CFG" --redact --no-banner ;;
esac

rc=$?
if [ "$rc" -eq 0 ]; then
  echo "[secret-scan] CLEAN — no secrets found"
else
  echo "[secret-scan] BLOCKED — secrets detected (rc=$rc)"
fi
exit "$rc"
