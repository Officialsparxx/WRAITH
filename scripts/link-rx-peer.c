// SPDX-License-Identifier: GPL-3.0-or-later
// Compiled only by check-link-rx.py against a local WRAITH-Link checkout.
// No ESP-IDF, GPIO, serial driver, device access or test responder enabled.
#include "elm.h"
#ifdef _WIN32
#include <fcntl.h>
#include <io.h>
#endif

static int print_reply(const char *reply) {
    return reply && fputs(reply, stdout) == EOF;
}

int main(void) {
#ifdef _WIN32
    if (_setmode(_fileno(stdin), _O_BINARY) == -1 ||
        _setmode(_fileno(stdout), _O_BINARY) == -1) return 2;
#endif
    WlElm link;
    wl_init(&link);
    for (int b; (b = getchar()) != EOF;) {
        const bool active = link.monitor;
        if (print_reply(wl_feed(&link, (uint8_t)b))) return 3;
        if (!active && link.monitor) {
            // Unsolicited offline traffic only, injected after ATMA.
            uint8_t frame[] = {0x48,0x6b,0x10,0x41,0x00,0x08,0x10,0x80,0x00,0xbb};
            uint8_t other[] = {0x28,0x99,0x10,0x81,0x41,0x0c,0,4,0xb9};
            if (print_reply(wl_observed(&link, frame, sizeof frame))) return 4;
            if (print_reply(wl_observed(&link, other, sizeof other))) return 5;
            frame[sizeof frame - 1] ^= 1;
            if (wl_observed(&link, frame, sizeof frame)) return 6;
        }
    }
    return ferror(stdin) || ferror(stdout) ? 1 : 0;
}
