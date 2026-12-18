#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>
#include <fcntl.h>
#include <sys/types.h>
#include <sys/wait.h>

static int run_silent(const char *cmd) {
  char full[1024];
  snprintf(full, sizeof(full), "%s >/dev/null 2>&1", cmd);
  return system(full);
}

static int health_up(void) {
  return run_silent("curl -fsS --noproxy '*' --max-time 1 http://127.0.0.1:3426/api/health") == 0;
}

static void ensure_daemon(void) {
  if (health_up()) return;
  char cmd[1024];
  snprintf(cmd, sizeof(cmd), "launchctl kickstart -k gui/%d/ai.devinpp.daemon", (int)getuid());
  run_silent(cmd);
  const char *home = getenv("HOME");
  for (int i = 0; i < 30; i += 1) {
    if (health_up()) return;
    usleep(200 * 1000);
    if (i == 10 && home && *home) {
      char cli[1024];
      snprintf(cli, sizeof(cli), "%s/.local/bin/devinpp", home);
      if (access(cli, X_OK) == 0) {
        pid_t child = fork();
        if (child == 0) {
          int nullfd = open("/dev/null", O_RDWR);
          if (nullfd >= 0) {
            dup2(nullfd, STDOUT_FILENO);
            dup2(nullfd, STDERR_FILENO);
            if (nullfd > STDERR_FILENO) close(nullfd);
          }
          execl(cli, cli, "start", (char *)NULL);
          _exit(127);
        } else if (child > 0) {
          int status = 0;
          while (waitpid(child, &status, 0) < 0) {
          }
        }
      }
    }
  }
}

static int has_flag(int argc, char **argv, const char *flag) {
  for (int i = 1; i < argc; i += 1) {
    if (strcmp(argv[i], flag) == 0) return 1;
  }
  return 0;
}

int main(int argc, char **argv) {
  ensure_daemon();

  if (has_flag(argc, argv, "--desktop")) {
    if (health_up()) {
      const char *payload = has_flag(argc, argv, "--restart")
        ? "{\"restartIfUnattached\":true}"
        : "{\"restartIfUnattached\":false}";
      char cmd[1024];
      snprintf(cmd, sizeof(cmd),
        "curl -fsS --noproxy '*' --max-time 35 -X POST -H 'content-type: application/json' -d '%s' http://127.0.0.1:3426/api/desktop/launch",
        payload);
      if (run_silent(cmd) == 0) return 0;
      fprintf(stderr, "devinpp: daemon desktop launch failed; falling back to direct open\n");
    }
    int rc = run_silent("open -a /Applications/Devin.app --args --remote-debugging-port=9222");
    return rc == 0 ? 0 : 1;
  }

  if (!health_up()) {
    fprintf(stderr, "devinpp: daemon unreachable after recovery attempts\n");
  }
  if (access("/Applications/Devin++ Menu.app", F_OK) == 0) {
    // menu bar app exists: ensure it is running, give it a beat to register the
    // devinpp:// scheme handler, then raise the native NSWindow (zero chrome).
    int already = run_silent("pgrep -f '/Contents/MacOS/Devin++ Menu'") == 0;
    run_silent("open -a '/Applications/Devin++ Menu.app'");
    if (!already) usleep(250 * 1000);
    return run_silent("open 'devinpp://open'") == 0 ? 0 : 1;
  }
  return run_silent("open http://127.0.0.1:3426/") == 0 ? 0 : 1;
}
