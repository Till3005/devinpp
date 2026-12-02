#include <unistd.h>
#include <stdlib.h>
#include <stdio.h>

int main(int argc, char **argv) {
  const char *port = getenv("DEVINPP_CDP_PORT");
  if (!port || !*port) port = "9222";
  char debug_arg[128];
  snprintf(debug_arg, sizeof(debug_arg), "--remote-debugging-port=%s", port);
  char **args = calloc((size_t)argc + 2, sizeof(char *));
  if (!args) return 1;
  args[0] = "/Applications/Devin.app/Contents/MacOS/Devin";
  args[1] = debug_arg;
  for (int i = 1; i < argc; i += 1) args[i + 1] = argv[i];
  execv(args[0], args);
  perror("execv");
  return 1;
}
