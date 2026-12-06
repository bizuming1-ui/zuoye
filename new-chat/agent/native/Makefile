# 编译 C 原生库:  make -C agent/native
# 没有编译器也没关系 —— Agent 会自动回退到等价的纯 Python 实现。
UNAME := $(shell uname -s 2>/dev/null)
CC ?= cc
CFLAGS ?= -O2 -Wall -Wextra -Wpedantic -std=c99 -fPIC -fvisibility=hidden -D_FORTIFY_SOURCE=2 -fstack-protector-strong

ifeq ($(UNAME),Darwin)
  LIB := libmjpeg_scan.dylib
  LDFLAGS := -dynamiclib
else
  LIB := libmjpeg_scan.so
  LDFLAGS := -shared
endif

all: $(LIB)

$(LIB): mjpeg_scan.c
	$(CC) $(CFLAGS) $(LDFLAGS) -o $@ $<

clean:
	rm -f libmjpeg_scan.so libmjpeg_scan.dylib

.PHONY: all clean
