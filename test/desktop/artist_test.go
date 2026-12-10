package bilibili_test

import (
	"encoding/json"
	"io"
	"net/http"
	"strconv"
	"strings"
	"testing"
)

func TestCreatorPagesKeepProviderOffsetAfterFiltering(t *testing.T) {
	original := http.DefaultTransport
	t.Cleanup(func() { http.DefaultTransport = original })
	var pages []int
	denied := true
	http.DefaultTransport = bundledTransport(func(request *http.Request) (*http.Response, error) {
		status := http.StatusOK
		var data any
		switch request.URL.Path {
		case "/x/web-interface/nav":
			data = map[string]any{"wbi_img": map[string]any{"img_url": "https://i.example/" + strings.Repeat("a", 32) + ".png", "sub_url": "https://i.example/" + strings.Repeat("b", 32) + ".png"}}
		case "/x/frontend/finger/spi":
			data = map[string]any{"b_3": "visitor-fixture", "b_4": "visitor-four"}
		case "/x/space/wbi/acc/info":
			data = map[string]any{"mid": 7, "name": "作者"}
		case "/x/relation/stat":
			data = map[string]any{"follower": 10}
		case "/x/space/wbi/arc/search":
			page, _ := strconv.Atoi(request.URL.Query().Get("pn"))
			pages = append(pages, page)
			if page == 2 && denied {
				denied, status = false, http.StatusPreconditionFailed
			}
			data = map[string]any{"page": map[string]any{"count": 60}, "list": map[string]any{"vlist": []any{
				map[string]any{"bvid": ""},
				map[string]any{"bvid": "BVpage" + strconv.Itoa(page), "title": "作品", "duration": 123},
			}}}
		default:
			t.Errorf("unexpected public request %s", request.URL.Path)
		}
		body, _ := json.Marshal(map[string]any{"code": 0, "data": data})
		return &http.Response{StatusCode: status, Header: http.Header{"Content-Type": {"application/json"}}, Body: io.NopCloser(strings.NewReader(string(body))), Request: request}, nil
	})
	source, err := loadBilibili("", t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer source.Close()
	first, err := source.Artist("7")
	if err != nil || len(first.Tracks) != 1 || !first.More || first.NextOffset != 25 {
		t.Fatalf("first page: %+v, %v", first, err)
	}
	if _, err := source.ArtistPage("7", first.NextOffset); err == nil {
		t.Fatal("creator continuation hid a request failure")
	}
	second, err := source.ArtistPage("7", first.NextOffset)
	if err != nil || len(second.Tracks) != 1 || !second.More || second.NextOffset != 50 {
		t.Fatalf("second page: %+v, %v", second, err)
	}
	last, err := source.ArtistPage("7", second.NextOffset)
	if err != nil || len(last.Tracks) != 1 || last.More || last.Tracks[0].ID == first.Tracks[0].ID {
		t.Fatalf("last page: %+v, %v", last, err)
	}
	if len(pages) != 4 || pages[0] != 1 || pages[1] != 2 || pages[2] != 2 || pages[3] != 3 {
		t.Fatalf("provider pages = %v", pages)
	}
}
