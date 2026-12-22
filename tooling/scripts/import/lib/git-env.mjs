// The prompt-free Git environment for reading a source (ADR 0009, ADR 0016).
/**
 * The environment for a Git command that must never prompt: no terminal prompt, no askpass, no credential manager dialog and SSH in batch mode unless the member set an SSH command (ADR 0009, ADR 0016).
 * @param {Record<string, string|undefined>} env The process environment.
 * @param {boolean} [configured] Whether Git has a core.sshCommand setting.
 * @returns {Record<string, string|undefined>} A new environment.
 */
export function sourceGitEnv(env, configured = false) {
  const result = {
    ...env,
    GIT_TERMINAL_PROMPT: "0",
    GIT_ASKPASS: "",
    GCM_INTERACTIVE: "never",
    GIT_OPTIONAL_LOCKS: "0",
    SSH_ASKPASS_REQUIRE: "never",
  };
  if (!env.GIT_SSH_COMMAND && !env.GIT_SSH && !configured) result.GIT_SSH_COMMAND = "ssh -o BatchMode=yes";
  return result;
}
