package bilibili_test

import (
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"mygo-music/internal/music"
)

func TestFavoriteRestrictionSurvivesRealHost(t *testing.T) {
	transport := http.DefaultTransport
	t.Cleanup(func() { http.DefaultTransport = transport })
	writes, requests := 0, 0
	http.DefaultTransport = bundledTransport(func(request *http.Request) (*http.Response, error) {
		requests++
		body := `{"code":0,"data":{}}`
		status := http.StatusOK
		header := make(http.Header)
		switch request.URL.Path {
		case "/x/web-interface/nav":
			body = `{"code":0,"data":{"isLogin":true,"mid":123}}`
		case "/x/v3/fav/folder/info":
			body = `{"code":0,"data":{"id":8,"upper":{"mid":123}}}`
		case "/x/web-interface/view":
			body = `{"code":0,"data":{"aid":7,"cid":9}}`
		case "/x/v3/fav/resource/deal":
			writes++
			status = http.StatusPreconditionFailed
			header.Set("Retry-After", "600")
		default:
			return nil, fmt.Errorf("unexpected request %s", request.URL.Path)
		}
		return &http.Response{StatusCode: status, Header: header, Body: io.NopCloser(strings.NewReader(body)), Request: request}, nil
	})
	data := t.TempDir()
	if err := os.MkdirAll(filepath.Join(data, "bilibili"), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(data, "bilibili", "storage.json"), []byte(`{"session":{"active":true,"cookie":"SESSDATA=fixture; DedeUserID=123; bili_jct=csrf"}}`), 0o600); err != nil {
		t.Fatal(err)
	}
	source, err := loadBilibili("", data)
	if err != nil {
		t.Fatal(err)
	}
	defer source.Close()
	for attempt := range 2 {
		err := source.AddToPlaylist("8", []string{"BVfixture"})
		if !errors.Is(err, music.ErrNetwork) || !strings.Contains(music.Reason(err), "HTTP 412") {
			t.Fatalf("attempt %d lost the restriction reason: %v", attempt, err)
		}
		if writes != 1 {
			t.Fatalf("restriction replayed a mutation: %d", writes)
		}
		if attempt == 0 {
			requestsBeforeRetry := requests
			defer func() {
				if requests != requestsBeforeRetry {
					t.Errorf("restricted retry sent another request: %d to %d", requestsBeforeRetry, requests)
				}
			}()
		}
	}
}
