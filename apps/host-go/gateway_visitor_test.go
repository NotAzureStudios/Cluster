package main

import (
	"net/http"
	"testing"
)

func TestVisitorAddress(t *testing.T) {
	for _, test := range []struct{ peer, cloudflare, forwarded, want string }{
		{"203.0.113.9:50000", "198.51.100.7", "198.51.100.7", ""}, // outside: whatever it claims is ignored
		{"127.0.0.1:50000", "", "", ""},
		{"127.0.0.1:50000", "198.51.100.7", "1.2.3.4", "198.51.100.7"},
		{"192.168.1.4:50000", "", "1.2.3.4, 198.51.100.7, 10.0.0.2", "198.51.100.7"},
		{"[::1]:50000", "", "2001:db8::7", "2001:db8::7"},
		{"10.0.0.5:50000", "not an address", "also not", ""},
	} {
		request := &http.Request{RemoteAddr: test.peer, Header: http.Header{}}
		if test.cloudflare != "" { request.Header.Set("CF-Connecting-IP", test.cloudflare) }
		if test.forwarded != "" { request.Header.Set("X-Forwarded-For", test.forwarded) }
		if got := visitorAddress(request); got != test.want { t.Errorf("%+v: got %q", test, got) }
	}
}
